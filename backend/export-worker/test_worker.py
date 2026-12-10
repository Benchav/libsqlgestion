import hashlib
import http.client
import json
import sqlite3
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

import worker


class ExportWorkerSourceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="libsqlite-worker-unit-")
        self.root = Path(self.temp.name)
        self.source = self.root / "source.db"
        self.work = self.root / "work"
        self.work.mkdir()
        db = sqlite3.connect(self.source)
        db.executescript(
            """
            CREATE TABLE items (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              name TEXT NOT NULL,
              parent_id INTEGER REFERENCES items(id)
            );
            INSERT INTO items (name, parent_id) VALUES ('one', NULL), ('two', 1);
            CREATE UNIQUE INDEX idx_items_name ON items(name);
            CREATE VIEW item_names AS SELECT name FROM items;
            CREATE TRIGGER item_audit AFTER INSERT ON items BEGIN SELECT 1; END;
            CREATE VIRTUAL TABLE item_fts USING fts5(name);
            INSERT INTO item_fts(name) VALUES ('one');
            """
        )
        db.commit()
        db.close()

    def tearDown(self):
        self.temp.cleanup()

    def test_source_state_keeps_regular_tables_and_reports_unsupported_objects(self):
        state = worker.source_state(self.source, self.work)
        self.assertEqual(state["tables"], ["items"])
        self.assertEqual(state["counts"], {"items": 2})
        self.assertEqual(state["primaryKeys"], {"items": ["id"]})
        self.assertEqual(state["uniqueIndexes"]["items"][0]["columns"], ["name"])
        self.assertEqual(len(state["foreignKeys"]["items"]), 1)
        codes = {item["code"] for item in state["warnings"]}
        self.assertIn("unsupported-view", codes)
        self.assertIn("unsupported-trigger", codes)
        self.assertIn("unsupported-virtual-table", codes)
        self.assertNotIn("sqlite-without-rowid", codes)

        snapshot = sqlite3.connect(state["snapshotPath"])
        try:
            names = [
                row[0]
                for row in snapshot.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
                )
            ]
            self.assertEqual(names, ["items", "sqlite_sequence"])
            self.assertEqual(snapshot.execute("PRAGMA integrity_check").fetchone()[0], "ok")
        finally:
            snapshot.close()

    def test_validation_accepts_matching_counts_and_sequences(self):
        source = {
            "counts": {"items": 2},
            "primaryKeys": {"items": ["id"]},
            "uniqueIndexes": {"items": [{"name": "idx_items_name"}]},
            "foreignKeys": {"items": [{"id": 0}]},
        }
        target = {
            "counts": {"items": 2},
            "constraints": {
                "items:p": {"count": 1, "invalid": 0},
                "items:u": {"count": 1, "invalid": 0},
                "items:f": {"count": 1, "invalid": 0},
            },
            "sequences": [
                {"table": "items", "column": "id", "lastValue": 2, "maxValue": 2},
            ],
        }
        result = worker.validate_source_against_target(source, target)
        self.assertEqual(result["sequences"], 1)
        self.assertEqual(result["warnings"], [])

    def test_validation_rejects_a_sequence_behind_the_data(self):
        source = {
            "counts": {"items": 5},
            "primaryKeys": {"items": ["id"]},
            "uniqueIndexes": {},
            "foreignKeys": {},
        }
        target = {
            "counts": {"items": 5},
            "constraints": {"items:p": {"count": 1, "invalid": 0}},
            "sequences": [
                {"table": "items", "column": "id", "lastValue": 3, "maxValue": 5},
            ],
        }
        with self.assertRaisesRegex(RuntimeError, "sequence validation failed"):
            worker.validate_source_against_target(source, target)

    def test_compare_targets_rejects_row_count_drift(self):
        expected = {
            "counts": {"items": 2},
            "constraints": {},
            "sequences": [],
        }
        actual = {
            "counts": {"items": 1},
            "constraints": {},
            "sequences": [],
        }
        with self.assertRaisesRegex(RuntimeError, "row-count mismatches"):
            worker.compare_targets(expected, actual)

    def test_uninitialized_empty_sequence_is_compared_safely(self):
        state = {
            "sequences": [
                {"table": "items", "column": "id", "lastValue": None, "maxValue": 0},
            ],
        }
        self.assertEqual(worker.normalized_sequences(state), [("items", "id", 1, 0)])

    def test_manifest_has_no_absolute_source_path(self):
        state = worker.source_state(self.source, self.work)
        self.assertNotIn(str(self.root), json.dumps(state["counts"]))
        self.assertNotIn("sourcePath", state)


class _NoopExecutor:
    def submit(self, _fn, *_args):
        return None


class ExportWorkerHttpTests(unittest.TestCase):
    TOKEN = "h" * 40

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="libsqlite-worker-http-")
        root = Path(self.temp.name)
        self.root = root
        self.original = {
            "ROOT": worker.ROOT,
            "INCOMING": worker.INCOMING,
            "JOBS": worker.JOBS,
            "STORE": worker.STORE,
            "TOKEN": worker.TOKEN,
            "EXECUTOR": worker.EXECUTOR,
            "MAX_QUEUE": worker.MAX_QUEUE,
        }
        worker.ROOT = root
        worker.INCOMING = root / "incoming"
        worker.JOBS = root / "jobs"
        worker.INCOMING.mkdir()
        worker.JOBS.mkdir()
        worker.STORE = worker.JobStore(worker.JOBS)
        worker.TOKEN = self.TOKEN
        worker.EXECUTOR = _NoopExecutor()
        worker.MAX_QUEUE = 2
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), worker.Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_address[1]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        for name, value in self.original.items():
            setattr(worker, name, value)
        self.temp.cleanup()

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            connection.request(method, path, body=body, headers=headers or {})
            response = connection.getresponse()
            payload = response.read()
            return response.status, payload
        finally:
            connection.close()

    def test_health_is_public_and_upload_requires_token(self):
        status, payload = self.request("GET", "/health")
        self.assertEqual(status, 200)
        self.assertIn(b"pgloader", payload)

        status, _payload = self.request("POST", "/jobs", body=b"x", headers={"content-length": "1"})
        self.assertEqual(status, 401)

    def test_uploads_a_verified_snapshot_and_lists_the_job(self):
        source = self.root / "source.db"
        db = sqlite3.connect(source)
        db.execute("CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT)")
        db.execute("INSERT INTO t(value) VALUES ('ok')")
        db.commit()
        db.close()
        body = source.read_bytes()
        digest = hashlib.sha256(body).hexdigest()
        headers = {
            "content-length": str(len(body)),
            "content-type": "application/vnd.sqlite3",
            "x-export-token": self.TOKEN,
            "x-export-database-id": "11111111-1111-4111-8111-111111111111",
            "x-export-database-name": "test-db",
            "x-export-sha256": digest,
        }
        status, payload = self.request("POST", "/jobs", body=body, headers=headers)
        self.assertEqual(status, 202, payload)
        job_id = json.loads(payload)["jobId"]
        self.assertTrue((worker.INCOMING / f"{job_id}.db").is_file())

        status, payload = self.request(
            "GET",
            f"/jobs/{job_id}",
            headers={"x-export-token": self.TOKEN},
        )
        self.assertEqual(status, 200)
        job = json.loads(payload)
        self.assertEqual(job["status"], "queued")
        self.assertNotIn("sourcePath", job)
        self.assertNotIn("sourceFile", job)

    def test_rejects_a_checksum_mismatch_without_creating_a_job(self):
        body = b"not-a-real-database"
        headers = {
            "content-length": str(len(body)),
            "x-export-token": self.TOKEN,
            "x-export-database-id": "11111111-1111-4111-8111-111111111111",
            "x-export-database-name": "test-db",
            "x-export-sha256": "0" * 64,
        }
        status, _payload = self.request("POST", "/jobs", body=body, headers=headers)
        self.assertEqual(status, 422)
        self.assertEqual(list(worker.INCOMING.iterdir()), [])
        self.assertEqual(worker.STORE.all(), [])


if __name__ == "__main__":
    unittest.main()
