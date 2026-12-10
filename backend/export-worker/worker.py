#!/usr/bin/env python3
"""Isolated PostgreSQL export worker.

The worker receives a consistent SQLite snapshot from the backend, converts it
to PostgreSQL with pgloader inside a temporary local PostgreSQL instance, then
validates the generated logical dumps before exposing them.

Security boundaries:
  * no Docker socket;
  * shared-secret authentication;
  * size and queue limits;
  * temporary PostgreSQL listens on loopback only;
  * output lives only under EXPORT_WORKER_ROOT;
  * the container is intended to run on an internal network with no published
    ports.

The worker never modifies the source SQLite file.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import re
import shutil
import signal
import sqlite3
import subprocess
import tempfile
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

LOG = logging.getLogger("export-worker")

WORKER_VERSION = "1.0"
PORT = int(os.environ.get("EXPORT_WORKER_PORT", "8099"))
TOKEN = os.environ.get("EXPORT_WORKER_TOKEN", "").strip()
ROOT = Path(os.environ.get("EXPORT_WORKER_ROOT", "/exports")).resolve()
INCOMING = ROOT / "incoming"
JOBS = ROOT / "jobs"
MAX_BYTES = int(os.environ.get("EXPORT_WORKER_MAX_BYTES", str(4 * 1024 * 1024 * 1024)))
RETENTION_HOURS = int(os.environ.get("EXPORT_WORKER_RETENTION_HOURS", "24"))
JOB_TIMEOUT = int(os.environ.get("EXPORT_WORKER_JOB_TIMEOUT_SECONDS", "1800"))
PG_PORT = int(os.environ.get("EXPORT_WORKER_PG_PORT", "55432"))
MAX_QUEUE = int(os.environ.get("EXPORT_WORKER_MAX_QUEUE", "4"))
CLEANUP_INTERVAL = int(os.environ.get("EXPORT_WORKER_CLEANUP_SECONDS", "900"))
NAME_RE = re.compile(r"^[A-Za-z0-9._ -]{1,120}$")
UUID_RE = re.compile(r"^[0-9a-fA-F-]{36}$")
SHA256_RE = re.compile(r"^[0-9a-fA-F]{64}$")

os.environ.setdefault("HOME", "/tmp")
os.environ.setdefault("PYTHONDONTWRITEBYTECODE", "1")


class CommandError(RuntimeError):
    pass


def utc_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sanitize_name(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._ -]+", "-", value or "").strip(" .-")
    return (cleaned[:120] or "database").strip()


def quote_sqlite(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'


def run(
    args: list[str],
    *,
    timeout: int | None = None,
    cwd: Path | None = None,
) -> subprocess.CompletedProcess:
    LOG.info("run: %s", " ".join(args))
    try:
        result = subprocess.run(
            args,
            cwd=str(cwd) if cwd else None,
            timeout=timeout,
            capture_output=True,
            text=True,
        )
    except subprocess.TimeoutExpired as error:
        detail = ""
        for stream in (error.stdout, error.stderr):
            if stream:
                if isinstance(stream, bytes):
                    stream = stream.decode("utf-8", errors="replace")
                detail += stream
        raise CommandError(
            f"command timed out after {timeout}s: {' '.join(args)}"
            + (f"\n{detail[-4000:]}" if detail else "")
        ) from error
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip()
        raise CommandError(
            f"command failed ({result.returncode}): {' '.join(args)}"
            + (f"\n{detail[-4000:]}" if detail else "")
        )
    return result


def run_to_log(
    args: list[str],
    log_path: Path,
    *,
    timeout: int | None = None,
) -> None:
    LOG.info("run: %s", " ".join(args))
    log_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        with log_path.open("w", encoding="utf-8") as handle:
            result = subprocess.run(
                args,
                stdout=handle,
                stderr=subprocess.STDOUT,
                text=True,
                timeout=timeout,
            )
    except subprocess.TimeoutExpired as error:
        detail = ""
        for stream in (error.stdout, error.stderr):
            if stream:
                if isinstance(stream, bytes):
                    stream = stream.decode("utf-8", errors="replace")
                detail += stream
        raise CommandError(
            f"command timed out after {timeout}s: {' '.join(args)}"
            + (f"\n{detail[-4000:]}" if detail else "")
        ) from error
    if result.returncode != 0:
        detail = ""
        try:
            detail = log_path.read_text(encoding="utf-8", errors="replace")[-4000:]
        except OSError:
            pass
        raise CommandError(
            f"command failed ({result.returncode}): {' '.join(args)}"
            + (f"\n{detail}" if detail.strip() else "")
        )


def warning(code: str, message: str, obj: str | None = None) -> dict:
    item = {"code": code, "message": message}
    if obj:
        item["object"] = obj
    return item


def command_version(args: list[str]) -> str | None:
    try:
        result = run(args, timeout=15)
    except CommandError:
        return None
    output = (result.stdout or result.stderr or "").strip()
    return output.splitlines()[0][:200] if output else None


class JobStore:
    def __init__(self, root: Path):
        self.root = root
        self.lock = threading.RLock()

    def path(self, job_id: str) -> Path:
        if not UUID_RE.fullmatch(job_id):
            raise ValueError("invalid job id")
        return self.root / job_id

    def job_file(self, job_id: str) -> Path:
        return self.path(job_id) / "job.json"

    def read(self, job_id: str) -> dict | None:
        try:
            path = self.job_file(job_id)
        except ValueError:
            return None
        if not path.is_file():
            return None
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None

    def write(self, job_id: str, payload: dict) -> None:
        directory = self.path(job_id)
        directory.mkdir(parents=True, exist_ok=True)
        os.chmod(directory, 0o700)
        target = self.job_file(job_id)
        temp = directory / ".job.json.tmp"
        temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        os.chmod(temp, 0o600)
        temp.replace(target)

    def create(self, job: dict) -> None:
        job_id = str(job.get("jobId") or "")
        self.path(job_id)
        self.write(job_id, job)

    def update(self, job_id: str, **changes) -> dict | None:
        with self.lock:
            current = self.read(job_id)
            if not current:
                return None
            current.update(changes)
            self.write(job_id, current)
            return current

    def delete(self, job_id: str) -> None:
        try:
            directory = self.path(job_id)
        except ValueError:
            return
        shutil.rmtree(directory, ignore_errors=True)

    def all(self) -> list[dict]:
        jobs: list[dict] = []
        for directory in self.root.glob("*"):
            if not directory.is_dir() or not UUID_RE.fullmatch(directory.name):
                continue
            job = self.read(directory.name)
            if job:
                jobs.append(job)
        return jobs

    def active_count(self) -> int:
        return sum(
            1 for job in self.all()
            if job.get("status") in ("queued", "converting", "validating")
        )


STORE = JobStore(JOBS)
EXECUTOR = None


def public_job(job: dict) -> dict:
    payload = dict(job)
    payload.pop("sourceFile", None)
    payload.pop("sourcePath", None)
    payload["downloadFormats"] = (
        ["sql", "dump", "manifest"] if job.get("status") == "ready" else []
    )
    return payload


def source_state(source_path: Path, work: Path) -> dict:
    snapshot_path = work / "pgloader.db"
    if snapshot_path.exists():
        snapshot_path.unlink()

    source_db = sqlite3.connect(f"file:{source_path}?mode=ro", uri=True)
    try:
        source_db.execute("PRAGMA busy_timeout = 30000")
        source_db.execute("PRAGMA foreign_keys = ON")
        integrity = source_db.execute("PRAGMA integrity_check").fetchone()
        if not integrity or integrity[0] != "ok":
            raise RuntimeError(
                f"source integrity check failed: {integrity[0] if integrity else 'unknown'}"
            )

        snapshot = sqlite3.connect(snapshot_path)
        try:
            snapshot.execute("PRAGMA journal_mode = DELETE")
            source_db.backup(snapshot)

            objects = snapshot.execute(
                "SELECT type, name, COALESCE(sql, '') FROM sqlite_master "
                "WHERE name NOT LIKE 'sqlite_%' AND type IN ('table', 'view', 'trigger') "
                "ORDER BY type, name"
            ).fetchall()
            indexes = snapshot.execute(
                "SELECT name, tbl_name, COALESCE(sql, '') FROM sqlite_master "
                "WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name"
            ).fetchall()

            virtual_tables = {
                name for kind, name, sql in objects
                if kind == "table" and sql.lstrip().upper().startswith("CREATE VIRTUAL TABLE")
            }
            shadow_suffixes = ("_data", "_idx", "_content", "_docsize", "_config")
            shadow_tables = {
                name for kind, name, _sql in objects
                if kind == "table" and any(
                    name.startswith(virtual + suffix)
                    for virtual in virtual_tables
                    for suffix in shadow_suffixes
                )
            }
            regular_tables = [
                name for kind, name, _sql in objects
                if kind == "table" and name not in virtual_tables and name not in shadow_tables
            ]

            warnings: list[dict] = []
            unsupported: list[dict] = []
            for kind, name, _sql in objects:
                if kind == "view":
                    unsupported.append({"type": "view", "name": name})
                    warnings.append(warning(
                        "unsupported-view",
                        "SQLite view is not recreated in PostgreSQL; review the source definition.",
                        name,
                    ))
                elif kind == "trigger":
                    unsupported.append({"type": "trigger", "name": name})
                    warnings.append(warning(
                        "unsupported-trigger",
                        "SQLite trigger is not recreated in PostgreSQL; implement equivalent application logic if required.",
                        name,
                    ))
                elif kind == "table" and name in virtual_tables:
                    unsupported.append({"type": "virtual_table", "name": name})
                    warnings.append(warning(
                        "unsupported-virtual-table",
                        "FTS/virtual table and its shadow tables are not exported.",
                        name,
                    ))

            schema_sql = "\n".join(
                [str(sql or "") for kind, name, sql in objects
                 if kind == "table" and name in regular_tables]
                + [str(sql or "") for _name, table, sql in indexes
                   if table in regular_tables]
            ).upper()
            user_version = int(snapshot.execute("PRAGMA user_version").fetchone()[0] or 0)
            application_id = int(snapshot.execute("PRAGMA application_id").fetchone()[0] or 0)
            if user_version or application_id:
                warnings.append(warning(
                    "sqlite-database-pragmas",
                    f"SQLite user_version={user_version} and application_id={application_id} are file-level settings and are not part of the PostgreSQL dump.",
                ))
            if "WITHOUT ROWID" in schema_sql:
                warnings.append(warning(
                    "sqlite-without-rowid",
                    "WITHOUT ROWID tables are converted to ordinary PostgreSQL tables; verify performance-sensitive queries.",
                ))
            if re.search(r"\bSTRICT\b", schema_sql):
                warnings.append(warning(
                    "sqlite-strict",
                    "SQLite STRICT tables are converted using pgloader inferred types; verify column definitions.",
                ))
            if "AUTOINCREMENT" in schema_sql:
                warnings.append(warning(
                    "sqlite-autoincrement",
                    "SQLite AUTOINCREMENT is converted to PostgreSQL identity/serial columns; sequence values are validated.",
                ))
            if re.search(r"\bGENERATED\b", schema_sql):
                warnings.append(warning(
                    "sqlite-generated-column",
                    "Generated columns may not keep the same expression in PostgreSQL; review the generated schema.",
                ))
            if re.search(r"\bCOLLATE\b", schema_sql):
                warnings.append(warning(
                    "sqlite-collation",
                    "SQLite collations such as NOCASE are not reproduced automatically; check ordering and uniqueness behavior.",
                ))
            if any("PARTIAL" in str(sql or "").upper() for _name, table, sql in indexes if table in regular_tables):
                warnings.append(warning(
                    "sqlite-partial-index",
                    "Partial indexes may not be recreated with identical semantics; review indexes in the dump.",
                ))

            counts: dict[str, int] = {}
            columns: dict[str, list[dict]] = {}
            primary_keys: dict[str, list[str]] = {}
            unique_indexes: dict[str, list[dict]] = {}
            foreign_keys: dict[str, list[dict]] = {}

            for table in regular_tables:
                quoted = quote_sqlite(table)
                counts[table] = int(snapshot.execute(f"SELECT COUNT(*) FROM {quoted}").fetchone()[0])

                table_columns = []
                pk_columns = []
                for row in snapshot.execute(f"PRAGMA table_info({quoted})").fetchall():
                    _cid, name, col_type, notnull, default, pk = row
                    table_columns.append({
                        "name": name,
                        "type": col_type or "",
                        "notNull": bool(notnull),
                        "default": default,
                        "primaryKey": int(pk) > 0,
                    })
                    if int(pk) > 0:
                        pk_columns.append((int(pk), name))
                columns[table] = table_columns
                primary_keys[table] = [name for _order, name in sorted(pk_columns)]

                unique = []
                for index_row in snapshot.execute(f"PRAGMA index_list({quoted})").fetchall():
                    _seq, index_name, is_unique, origin, partial = index_row
                    if not int(is_unique) or origin == "pk":
                        continue
                    index_columns = [
                        str(info[2])
                        for info in snapshot.execute(
                            f"PRAGMA index_info({quote_sqlite(str(index_name))})"
                        ).fetchall()
                        if info[2] is not None
                    ]
                    unique.append({
                        "name": index_name,
                        "columns": index_columns,
                        "partial": bool(partial),
                    })
                unique_indexes[table] = unique

                by_id: dict[int, dict] = {}
                for fk_row in snapshot.execute(f"PRAGMA foreign_key_list({quoted})").fetchall():
                    fk_id, seq, parent, from_col, to_col, on_update, on_delete, match = fk_row
                    item = by_id.setdefault(int(fk_id), {
                        "id": int(fk_id),
                        "table": parent,
                        "onUpdate": on_update,
                        "onDelete": on_delete,
                        "match": match,
                        "columns": [],
                    })
                    item["columns"].append({
                        "seq": int(seq),
                        "from": from_col,
                        "to": to_col,
                    })
                foreign_keys[table] = list(by_id.values())

            violations = snapshot.execute("PRAGMA foreign_key_check").fetchall()
            if violations:
                warnings.append(warning(
                    "sqlite-foreign-key-violations",
                    f"Source contains {len(violations)} foreign-key violation row(s); PostgreSQL FK creation may fail.",
                ))

            # pgloader cannot reproduce views, triggers or virtual tables. Drop
            # them from the disposable snapshot so the load is deterministic.
            # They remain listed in the manifest as unsupported objects.
            snapshot.execute("PRAGMA foreign_keys = OFF")
            for kind, name, _sql in objects:
                quoted = quote_sqlite(name)
                if kind == "trigger":
                    snapshot.execute(f"DROP TRIGGER IF EXISTS {quoted}")
            for kind, name, _sql in objects:
                quoted = quote_sqlite(name)
                if kind == "view":
                    snapshot.execute(f"DROP VIEW IF EXISTS {quoted}")
            for name in virtual_tables:
                snapshot.execute(f"DROP TABLE IF EXISTS {quote_sqlite(name)}")
            for name in shadow_tables:
                snapshot.execute(f"DROP TABLE IF EXISTS {quote_sqlite(name)}")
            snapshot.commit()
            snapshot.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        finally:
            snapshot.close()
    finally:
        source_db.close()

    verifier = sqlite3.connect(f"file:{snapshot_path}?mode=ro", uri=True)
    try:
        integrity = verifier.execute("PRAGMA integrity_check").fetchone()
        if not integrity or integrity[0] != "ok":
            raise RuntimeError(
                f"disposable snapshot integrity check failed: {integrity[0] if integrity else 'unknown'}"
            )
    finally:
        verifier.close()

    return {
        "snapshotPath": snapshot_path,
        "sourceBytes": source_path.stat().st_size,
        "sourceSha256": file_sha256(source_path),
        "tables": regular_tables,
        "counts": counts,
        "columns": columns,
        "primaryKeys": primary_keys,
        "uniqueIndexes": unique_indexes,
        "foreignKeys": foreign_keys,
        "unsupported": unsupported,
        "warnings": warnings,
    }


def psql_json(database: str, sql: str, port: int) -> object:
    result = run(
        [
            "psql", "-h", "127.0.0.1", "-p", str(port), "-U", "postgres",
            "-d", database, "-At", "-v", "ON_ERROR_STOP=1", "-c", sql,
        ],
        timeout=120,
    )
    text = (result.stdout or "").strip()
    if not text:
        return None
    return json.loads(text)


def psql_text(database: str, sql: str, port: int) -> str:
    result = run(
        [
            "psql", "-h", "127.0.0.1", "-p", str(port), "-U", "postgres",
            "-d", database, "-At", "-v", "ON_ERROR_STOP=1", "-c", sql,
        ],
        timeout=120,
    )
    return (result.stdout or "").strip()


def target_state(database: str, port: int) -> dict:
    counts = psql_json(database, """
      SELECT COALESCE(jsonb_object_agg(tablename::text, cnt), '{}'::jsonb)
      FROM (
        SELECT tablename,
               (xpath('/row/cnt/text()',
                      query_to_xml(format('SELECT count(*) AS cnt FROM %I.%I', schemaname, tablename),
                                   false, true, '')))[1]::text::bigint AS cnt
        FROM pg_tables
        WHERE schemaname = 'public'
      ) s;
    """, port) or {}

    constraints = psql_json(database, """
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'table', relname,
               'type', contype,
               'count', cnt,
               'invalid', invalid_count
             )), '[]'::jsonb)
      FROM (
        SELECT c.relname,
               con.contype,
               count(*)::int AS cnt,
               count(*) FILTER (WHERE NOT con.convalidated)::int AS invalid_count
        FROM pg_constraint con
        JOIN pg_class c ON c.oid = con.conrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
        GROUP BY c.relname, con.contype
      ) s;
    """, port) or []

    sequences = psql_json(database, """
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'table', table_name,
               'column', column_name,
               'sequence', seq_name,
               'lastValue', last_value,
               'maxValue', max_value
             )), '[]'::jsonb)
      FROM (
        SELECT c.relname AS table_name,
               a.attname AS column_name,
               ps.sequencename AS seq_name,
               ps.last_value,
               (xpath('/row/max/text()',
                      query_to_xml(format('SELECT COALESCE(MAX(%I), 0) AS max FROM %I.%I',
                                          a.attname, n.nspname, c.relname),
                                   false, true, '')))[1]::text::bigint AS max_value
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid
        LEFT JOIN pg_attrdef ad ON ad.adrelid = c.oid AND ad.adnum = a.attnum
        LEFT JOIN pg_class seq
               ON seq.oid = to_regclass(pg_get_serial_sequence(
                    format('%I.%I', n.nspname, c.relname), a.attname))
        LEFT JOIN pg_sequences ps
               ON ps.schemaname = n.nspname AND ps.sequencename = seq.relname
        WHERE n.nspname = 'public'
          AND c.relkind = 'r'
          AND a.attnum > 0
          AND NOT a.attisdropped
          AND (a.attidentity <> ''
               OR (ad.adbin IS NOT NULL
                   AND pg_get_expr(ad.adbin, ad.adrelid) LIKE 'nextval(%'))
        ORDER BY c.relname, a.attname
      ) s;
    """, port) or []

    return {
        "counts": {str(name).lower(): int(count) for name, count in dict(counts).items()},
        "constraints": {
            f"{str(item['table']).lower()}:{item['type']}": {
                "count": int(item["count"]),
                "invalid": int(item["invalid"]),
            }
            for item in constraints
        },
        "sequences": [
            {
                "table": str(item["table"]).lower(),
                "column": str(item["column"]),
                "sequence": item.get("sequence"),
                "lastValue": int(item["lastValue"]) if item.get("lastValue") is not None else None,
                "maxValue": int(item["maxValue"]) if item.get("maxValue") is not None else None,
            }
            for item in sequences
        ],
    }


def normalized_sequences(state: dict) -> list[tuple]:
    result = []
    for item in state["sequences"]:
        last_value = item.get("lastValue")
        max_value = item.get("maxValue")
        # pg_sequences.last_value can be NULL for a sequence that has never
        # been read. Treat that as the harmless initial value 1 only when the
        # table is empty; a table with rows must have a real sequence value.
        if last_value is None and max_value == 0:
            last_value = 1
        result.append((item["table"], item["column"], last_value, max_value))
    return sorted(result)


def compare_targets(expected: dict, actual: dict) -> None:
    if expected["counts"] != actual["counts"]:
        missing = sorted(set(expected["counts"]) - set(actual["counts"]))
        extra = sorted(set(actual["counts"]) - set(expected["counts"]))
        mismatched = sorted(
            name for name in expected["counts"]
            if name in actual["counts"] and expected["counts"][name] != actual["counts"][name]
        )
        details = []
        if missing:
            details.append(f"missing tables: {', '.join(missing[:10])}")
        if extra:
            details.append(f"extra tables: {', '.join(extra[:10])}")
        if mismatched:
            details.append(f"row-count mismatches: {', '.join(mismatched[:10])}")
        raise RuntimeError("restored dump does not match the source: " + "; ".join(details))

    expected_constraints = expected["constraints"]
    actual_constraints = actual["constraints"]
    if expected_constraints != actual_constraints:
        raise RuntimeError("restored dump has different constraints from the validated database")

    if normalized_sequences(expected) != normalized_sequences(actual):
        raise RuntimeError("restored dump has different sequence values from the validated database")


def validate_source_against_target(source: dict, target: dict) -> dict:
    source_counts = {str(name).lower(): int(count) for name, count in source["counts"].items()}
    missing = sorted(set(source_counts) - set(target["counts"]))
    extra = sorted(set(target["counts"]) - set(source_counts))
    mismatched = sorted(
        name for name in source_counts
        if name in target["counts"] and source_counts[name] != target["counts"][name]
    )
    if missing or extra or mismatched:
        details = []
        if missing:
            details.append(f"missing tables: {', '.join(missing[:10])}")
        if extra:
            details.append(f"unexpected tables: {', '.join(extra[:10])}")
        if mismatched:
            details.append(f"row-count mismatches: {', '.join(mismatched[:10])}")
        raise RuntimeError("pgloader validation failed: " + "; ".join(details))

    warnings: list[dict] = []
    for table, pk_columns in source["primaryKeys"].items():
        if pk_columns and target["constraints"].get(f"{table.lower()}:p", {}).get("count", 0) == 0:
            warnings.append(warning(
                "missing-primary-key",
                "Source primary key is not present in PostgreSQL.",
                table,
            ))
    for table, indexes in source["uniqueIndexes"].items():
        if indexes and target["constraints"].get(f"{table.lower()}:u", {}).get("count", 0) < len(indexes):
            warnings.append(warning(
                "missing-unique-constraint",
                f"Source has {len(indexes)} unique index(es); PostgreSQL has fewer unique constraints/indexes.",
                table,
            ))
    for table, fks in source["foreignKeys"].items():
        if fks and target["constraints"].get(f"{table.lower()}:f", {}).get("count", 0) < len(fks):
            warnings.append(warning(
                "missing-foreign-key",
                f"Source has {len(fks)} foreign key(s); PostgreSQL has fewer foreign keys.",
                table,
            ))

    invalid_constraints = [
        key for key, item in target["constraints"].items() if item.get("invalid")
    ]
    if invalid_constraints:
        raise RuntimeError(
            "PostgreSQL contains invalid constraints: " + ", ".join(invalid_constraints[:10])
        )

    for item in target["sequences"]:
        last_value = item.get("lastValue")
        max_value = item.get("maxValue")
        if max_value is None:
            raise RuntimeError(
                f"sequence validation failed for {item['table']}.{item['column']}: missing max value"
            )
        if last_value is None:
            if max_value == 0:
                warnings.append(warning(
                    "empty-sequence",
                    "Sequence for an empty table was not initialized; PostgreSQL will start at 1.",
                    f"{item['table']}.{item['column']}",
                ))
                continue
            raise RuntimeError(
                f"sequence validation failed for {item['table']}.{item['column']}: "
                f"last=NULL max={max_value}"
            )
        if last_value < max_value:
            raise RuntimeError(
                f"sequence validation failed for {item['table']}.{item['column']}: "
                f"last={last_value} max={max_value}"
            )

    return {"warnings": warnings, "sequences": len(target["sequences"])}


def restore_plain(sql_path: Path, database: str, port: int) -> None:
    run(
        ["dropdb", "--if-exists", "-h", "127.0.0.1", "-p", str(port), "-U", "postgres", database],
        timeout=60,
    )
    run(
        ["createdb", "-h", "127.0.0.1", "-p", str(port), "-U", "postgres", database],
        timeout=60,
    )
    run(
        [
            "psql", "-h", "127.0.0.1", "-p", str(port), "-U", "postgres",
            "-d", database, "-v", "ON_ERROR_STOP=1", "-f", str(sql_path),
        ],
        timeout=JOB_TIMEOUT,
    )


def restore_custom(dump_path: Path, database: str, port: int) -> None:
    run(
        ["dropdb", "--if-exists", "-h", "127.0.0.1", "-p", str(port), "-U", "postgres", database],
        timeout=60,
    )
    run(
        ["createdb", "-h", "127.0.0.1", "-p", str(port), "-U", "postgres", database],
        timeout=60,
    )
    run(
        [
            "pg_restore", "-h", "127.0.0.1", "-p", str(port), "-U", "postgres",
            "-d", database, "--exit-on-error", "--no-owner", "--no-privileges",
            str(dump_path),
        ],
        timeout=JOB_TIMEOUT,
    )


def write_json(path: Path, payload: dict) -> None:
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.chmod(path, 0o600)


def export_job(job_id: str) -> None:
    job = STORE.read(job_id)
    if not job:
        return
    job_dir = STORE.path(job_id)
    work = job_dir / "work"
    pgdata = work / "pgdata"
    source_path = INCOMING / f"{job_id}.db"
    pgloader_log = job_dir / "pgloader.log"
    started_at = utc_now()
    STORE.update(job_id, status="converting", phase="preparing source", startedAt=started_at, error=None)

    try:
        if not source_path.is_file():
            raise RuntimeError("uploaded source snapshot is missing")
        if source_path.stat().st_size > MAX_BYTES:
            raise RuntimeError(f"source exceeds the {MAX_BYTES} byte limit")

        free = shutil.disk_usage(ROOT).free
        required = source_path.stat().st_size * 4 + 512 * 1024 * 1024
        if free < required:
            raise RuntimeError(
                "not enough free disk space for the temporary PostgreSQL instance and dumps"
            )

        shutil.rmtree(work, ignore_errors=True)
        work.mkdir(parents=True, exist_ok=True)
        os.chmod(work, 0o700)
        (work / "tmp").mkdir(parents=True, exist_ok=True)
        tempfile.tempdir = str(work / "tmp")
        STORE.update(job_id, phase="creating disposable SQLite snapshot")
        source = source_state(source_path, work)

        if not source["tables"]:
            source["warnings"].append(warning(
                "empty-database",
                "No ordinary SQLite tables were found; the PostgreSQL dump is an empty valid schema.",
            ))

        pgdata.mkdir(parents=True, exist_ok=True)
        os.chmod(pgdata, 0o700)
        port = PG_PORT
        os.environ["PGHOST"] = "127.0.0.1"
        os.environ["PGPORT"] = str(port)
        STORE.update(job_id, phase="starting temporary PostgreSQL")
        run(
            [
                "initdb", "-D", str(pgdata), "-A", "trust", "-U", "postgres",
                "--encoding=UTF8", "--locale=C", "--no-sync",
            ],
            timeout=120,
        )
        postgres_log = work / "postgres.log"
        try:
            run(
                [
                    "pg_ctl", "-D", str(pgdata), "-l", str(postgres_log), "-o",
                    f"-p {port} -k /tmp -c listen_addresses=127.0.0.1 "
                    "-c fsync=off -c synchronous_commit=off -c full_page_writes=off "
                    "-c max_connections=20",
                    "-w", "start",
                ],
                timeout=120,
            )
        except Exception as error:  # noqa: BLE001
            detail = ""
            try:
                detail = postgres_log.read_text(encoding="utf-8", errors="replace")[-4000:]
            except OSError:
                pass
            raise RuntimeError(
                f"PostgreSQL failed to start: {error}"
                + (f"\n{detail}" if detail.strip() else "")
            ) from error

        try:
            run(
                ["createdb", "-h", "127.0.0.1", "-p", str(port), "-U", "postgres", "export"],
                timeout=60,
            )
            if source["tables"]:
                load_file = work / "load.load"
                load_file.write_text(
                    "LOAD DATABASE\n"
                    f"     FROM sqlite://{work / 'pgloader.db'}\n"
                    f"     INTO postgresql://postgres@127.0.0.1:{port}/export\n\n"
                    " WITH include drop,\n"
                    "      create tables,\n"
                    "      create indexes,\n"
                    "      reset sequences,\n"
                    "      downcase identifiers\n"
                    " SET work_mem to '64MB', maintenance_work_mem to '256MB';\n",
                    encoding="utf-8",
                )
                STORE.update(job_id, phase="loading data with pgloader")
                run_to_log(["pgloader", str(load_file)], pgloader_log, timeout=JOB_TIMEOUT)

            STORE.update(job_id, status="validating", phase="validating tables and sequences")
            loaded_state = target_state("export", port)
            source_validation = validate_source_against_target(source, loaded_state)
            source["warnings"].extend(source_validation["warnings"])

            name = sanitize_name(str(job.get("name") or "database"))
            sql_path = job_dir / f"{name}.postgres.sql"
            dump_path = job_dir / f"{name}.postgres.dump"
            manifest_path = job_dir / f"{name}.postgres.manifest.json"

            STORE.update(job_id, phase="generating PostgreSQL dumps")
            run(
                [
                    "pg_dump", "-h", "127.0.0.1", "-p", str(port), "-U", "postgres",
                    "-d", "export", "--no-owner", "--no-privileges",
                    "--format=plain", f"--file={sql_path}",
                ],
                timeout=JOB_TIMEOUT,
            )
            run(
                [
                    "pg_dump", "-h", "127.0.0.1", "-p", str(port), "-U", "postgres",
                    "-d", "export", "--no-owner", "--no-privileges",
                    "--format=custom", f"--file={dump_path}",
                ],
                timeout=JOB_TIMEOUT,
            )

            STORE.update(job_id, phase="restoring and validating plain SQL dump")
            restore_plain(sql_path, "export_verify_sql", port)
            restored_sql_state = target_state("export_verify_sql", port)
            compare_targets(loaded_state, restored_sql_state)

            STORE.update(job_id, phase="restoring and validating custom dump")
            restore_custom(dump_path, "export_verify_dump", port)
            restored_dump_state = target_state("export_verify_dump", port)
            compare_targets(loaded_state, restored_dump_state)

            pgloader_version = command_version(["pgloader", "--version"])
            postgres_version = psql_text("export", "SELECT current_setting('server_version');", port)
            row_count = sum(int(count) for count in source["counts"].values())
            warnings = source["warnings"]
            constraint_warnings = len([
                w for w in warnings
                if "constraint" in w["code"] or "key" in w["code"]
            ])
            validation = {
                "sourceIntegrity": "ok",
                "tables": True,
                "rowCounts": True,
                "constraintsValid": True,
                "constraintParityWarnings": constraint_warnings,
                "sequences": True,
                "plainRestore": True,
                "customRestore": True,
                "warnings": len(warnings),
            }
            manifest = {
                "format": "postgresql",
                "workerVersion": WORKER_VERSION,
                "createdAt": utc_now(),
                "databaseId": str(job.get("databaseId") or ""),
                "databaseName": str(job.get("name") or ""),
                "source": {
                    "bytes": source["sourceBytes"],
                    "sha256": source["sourceSha256"],
                    "tables": len(source["tables"]),
                    "rows": row_count,
                },
                "target": {
                    "postgresVersion": str(postgres_version or "unknown"),
                    "pgloaderVersion": pgloader_version or "unknown",
                },
                "validation": validation,
                "tableCounts": source["counts"],
                "unsupportedObjects": source["unsupported"],
                "warnings": warnings,
                "artifacts": {
                    "sql": {"file": sql_path.name, "bytes": sql_path.stat().st_size, "sha256": file_sha256(sql_path)},
                    "dump": {"file": dump_path.name, "bytes": dump_path.stat().st_size, "sha256": file_sha256(dump_path)},
                    "manifest": {"file": manifest_path.name},
                },
            }
            write_json(manifest_path, manifest)

            STORE.update(
                job_id,
                status="ready",
                phase="ready",
                finishedAt=utc_now(),
                sourceBytes=source["sourceBytes"],
                sourceSha256=source["sourceSha256"],
                sourceTables=len(source["tables"]),
                sourceRows=row_count,
                sqlBytes=sql_path.stat().st_size,
                dumpBytes=dump_path.stat().st_size,
                validation=validation,
                warnings=warnings,
                files={
                    "sql": sql_path.name,
                    "dump": dump_path.name,
                    "manifest": manifest_path.name,
                    "log": pgloader_log.name,
                },
                error=None,
            )
            LOG.info("job %s completed: %s tables, %s rows", job_id, len(source["tables"]), row_count)
        finally:
            try:
                run(
                    ["pg_ctl", "-D", str(pgdata), "-m", "fast", "-w", "stop"],
                    timeout=120,
                )
            except Exception as error:  # noqa: BLE001
                LOG.warning("job %s: could not stop PostgreSQL: %s", job_id, error)
    except Exception as error:  # noqa: BLE001
        LOG.exception("job %s failed", job_id)
        for pattern in ("*.postgres.sql", "*.postgres.dump", "*.postgres.manifest.json"):
            for candidate in job_dir.glob(pattern):
                try:
                    candidate.unlink()
                except OSError:
                    pass
        STORE.update(
            job_id,
            status="failed",
            phase="failed",
            finishedAt=utc_now(),
            error=str(error)[:4000],
            files={"log": pgloader_log.name} if pgloader_log.is_file() else {},
        )
    finally:
        shutil.rmtree(work, ignore_errors=True)
        try:
            source_path.unlink(missing_ok=True)
        except OSError:
            pass


class Handler(BaseHTTPRequestHandler):
    server_version = f"LibSQLiteExportWorker/{WORKER_VERSION}"

    def log_message(self, fmt: str, *args) -> None:  # noqa: A003
        LOG.info("%s - %s", self.address_string(), fmt % args)

    def _authorized(self) -> bool:
        if not TOKEN:
            return False
        provided = self.headers.get("x-export-token", "")
        return hmac.compare_digest(provided, TOKEN)

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-store")
        self.send_header("x-content-type-options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def _send_error(self, status: int, message: str) -> None:
        self._send_json(status, {"error": message})

    def _parts(self) -> list[str]:
        return [part for part in urlparse(self.path).path.split("/") if part]

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            pgloader = shutil.which("pgloader")
            pg_ctl = shutil.which("pg_ctl")
            psql = shutil.which("psql")
            writable = os.access(ROOT, os.W_OK)
            self._send_json(200, {
                "ok": bool(pgloader and pg_ctl and psql and writable),
                "pgloader": bool(pgloader),
                "version": WORKER_VERSION,
            })
            return

        if not self._authorized():
            self._send_error(401, "unauthorized")
            return

        parts = self._parts()
        if len(parts) == 2 and parts[0] == "jobs":
            job = STORE.read(parts[1])
            if not job:
                self._send_error(404, "job not found")
                return
            self._send_json(200, public_job(job))
            return

        if len(parts) == 3 and parts[0] == "jobs" and parts[2] == "download":
            self._download(parts[1], parse_qs(parsed.query))
            return

        self._send_error(404, "not found")

    def _download(self, job_id: str, query: dict) -> None:
        job = STORE.read(job_id)
        if not job:
            self._send_error(404, "job not found")
            return
        if job.get("status") != "ready":
            self._send_error(409, "job is not ready")
            return
        fmt = (query.get("format") or [""])[0]
        if fmt not in ("sql", "dump", "manifest"):
            self._send_error(422, "format must be sql, dump or manifest")
            return
        files = job.get("files") or {}
        file_name = files.get(fmt)
        if not file_name:
            self._send_error(404, "file not available")
            return
        job_dir = STORE.path(job_id)
        path = job_dir / Path(str(file_name)).name
        try:
            path.relative_to(job_dir)
        except ValueError:
            self._send_error(404, "file not available")
            return
        if not path.is_file():
            self._send_error(404, "file not found")
            return
        content_type = {
            "sql": "application/sql; charset=utf-8",
            "dump": "application/octet-stream",
            "manifest": "application/json; charset=utf-8",
        }[fmt]
        safe_name = f"{sanitize_name(str(job.get('name') or 'database'))}.postgres.{fmt if fmt != 'manifest' else 'manifest.json'}"
        self.send_response(200)
        self.send_header("content-type", content_type)
        self.send_header("content-length", str(path.stat().st_size))
        self.send_header("content-disposition", f'attachment; filename="{safe_name}"')
        self.send_header("cache-control", "no-store")
        self.send_header("x-content-type-options", "nosniff")
        self.end_headers()
        try:
            with path.open("rb") as handle:
                shutil.copyfileobj(handle, self.wfile, length=1024 * 1024)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_POST(self) -> None:  # noqa: N802
        if urlparse(self.path).path != "/jobs":
            self._send_error(404, "not found")
            return
        if not self._authorized():
            self._send_error(401, "unauthorized")
            return
        if STORE.active_count() >= MAX_QUEUE:
            self._send_error(429, "export worker queue is full")
            return

        length_header = self.headers.get("content-length")
        if not length_header or not length_header.isdigit():
            self._send_error(411, "content-length is required")
            return
        length = int(length_header)
        if length <= 0 or length > MAX_BYTES:
            self._send_error(413, f"source must be between 1 and {MAX_BYTES} bytes")
            return

        database_id = (self.headers.get("x-export-database-id") or "").strip()
        if not database_id or len(database_id) > 128 or not re.fullmatch(r"[A-Za-z0-9-]+", database_id):
            self._send_error(422, "invalid database id")
            return
        name = sanitize_name(self.headers.get("x-export-database-name") or "database")
        if not NAME_RE.fullmatch(name):
            self._send_error(422, "invalid database name")
            return
        expected_sha = (self.headers.get("x-export-sha256") or "").strip().lower()
        if not SHA256_RE.fullmatch(expected_sha):
            self._send_error(422, "invalid source checksum")
            return

        job_id = str(uuid.uuid4())
        temp_path = INCOMING / f".{job_id}.db.tmp"
        source_path = INCOMING / f"{job_id}.db"
        digest = hashlib.sha256()
        received = 0
        try:
            INCOMING.mkdir(parents=True, exist_ok=True)
            os.chmod(INCOMING, 0o700)
            with temp_path.open("wb") as handle:
                remaining = length
                while remaining > 0:
                    chunk = self.rfile.read(min(remaining, 1024 * 1024))
                    if not chunk:
                        raise ValueError("upload ended before content-length bytes were received")
                    remaining -= len(chunk)
                    received += len(chunk)
                    if received > MAX_BYTES:
                        raise ValueError("upload exceeds the configured maximum size")
                    digest.update(chunk)
                    handle.write(chunk)
                handle.flush()
                os.fsync(handle.fileno())
            os.chmod(temp_path, 0o600)

            if received != length:
                raise ValueError("upload size does not match content-length")
            actual_sha = digest.hexdigest()
            if not hmac.compare_digest(actual_sha, expected_sha):
                raise ValueError("uploaded snapshot checksum does not match the declared checksum")
            temp_path.replace(source_path)
            os.chmod(source_path, 0o600)

            STORE.create({
                "jobId": job_id,
                "databaseId": database_id,
                "name": name,
                "status": "queued",
                "phase": "queued",
                "createdAt": utc_now(),
                "sourceBytes": received,
                "sourceSha256": actual_sha,
                "sourceFile": source_path.name,
            })
            try:
                EXECUTOR.submit(export_job, job_id)
            except Exception:
                STORE.delete(job_id)
                source_path.unlink(missing_ok=True)
                raise
            self._send_json(202, {
                "jobId": job_id,
                "status": "queued",
                "bytes": received,
            })
        except (ValueError, OSError) as error:
            for candidate in (temp_path, source_path):
                try:
                    candidate.unlink(missing_ok=True)
                except OSError:
                    pass
            self._send_error(422, str(error)[:1000])
        except Exception as error:  # noqa: BLE001
            LOG.exception("upload failed")
            for candidate in (temp_path, source_path):
                try:
                    candidate.unlink(missing_ok=True)
                except OSError:
                    pass
            self._send_error(500, f"upload failed: {error}".slice(0, 1000))

    def do_DELETE(self) -> None:  # noqa: N802
        if not self._authorized():
            self._send_error(401, "unauthorized")
            return
        parts = self._parts()
        if len(parts) != 2 or parts[0] != "jobs":
            self._send_error(404, "not found")
            return
        job = STORE.read(parts[1])
        if not job:
            self._send_error(404, "job not found")
            return
        if job.get("status") in ("queued", "converting", "validating"):
            self._send_error(409, "job is still running")
            return
        STORE.delete(parts[1])
        try:
            (INCOMING / f"{parts[1]}.db").unlink(missing_ok=True)
        except OSError:
            pass
        self._send_json(200, {"ok": True})


def cleanup_loop(stop_event: threading.Event) -> None:
    while not stop_event.wait(CLEANUP_INTERVAL):
        cutoff = time.time() - RETENTION_HOURS * 3600
        for job in STORE.all():
            if job.get("status") not in ("ready", "failed"):
                continue
            job_id = str(job.get("jobId") or "")
            try:
                mtime = STORE.path(job_id).stat().st_mtime
            except (OSError, ValueError):
                continue
            if mtime < cutoff:
                LOG.info("removing expired export job %s", job_id)
                STORE.delete(job_id)
                try:
                    (INCOMING / f"{job_id}.db").unlink(missing_ok=True)
                except OSError:
                    pass
        for candidate in INCOMING.glob(".*.tmp"):
            try:
                if candidate.stat().st_mtime < cutoff:
                    candidate.unlink(missing_ok=True)
            except OSError:
                pass


def recover_jobs() -> None:
    """Resume work that was interrupted by a worker restart.

    The uploaded source is kept until a job reaches a terminal state, so queued
    or in-flight jobs can be retried safely. A retry starts from a clean work
    directory and never reuses a half-written PostgreSQL data directory.
    """
    for job in STORE.all():
        if job.get("status") not in ("queued", "converting", "validating"):
            continue
        job_id = str(job.get("jobId") or "")
        source = INCOMING / f"{job_id}.db"
        if source.is_file():
            LOG.info("recovering interrupted export job %s", job_id)
            STORE.update(
                job_id,
                status="queued",
                phase="queued",
                error=None,
                recoveredAt=utc_now(),
            )
            EXECUTOR.submit(export_job, job_id)
        else:
            STORE.update(
                job_id,
                status="failed",
                phase="failed",
                finishedAt=utc_now(),
                error="source snapshot was lost after a worker restart",
            )


def validate_config() -> None:
    if not TOKEN:
        raise SystemExit("EXPORT_WORKER_TOKEN is required")
    if len(TOKEN) < 32:
        raise SystemExit("EXPORT_WORKER_TOKEN must contain at least 32 characters")
    if MAX_BYTES <= 0 or JOB_TIMEOUT <= 0 or MAX_QUEUE <= 0:
        raise SystemExit("EXPORT_WORKER_MAX_BYTES, JOB_TIMEOUT and MAX_QUEUE must be positive")
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", ROOT.name or "exports"):
        raise SystemExit("EXPORT_WORKER_ROOT has an invalid name")


def main() -> None:
    global EXECUTOR
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    os.umask(0o077)
    validate_config()

    ROOT.mkdir(parents=True, exist_ok=True)
    INCOMING.mkdir(parents=True, exist_ok=True)
    JOBS.mkdir(parents=True, exist_ok=True)
    os.chmod(INCOMING, 0o700)
    os.chmod(JOBS, 0o700)
    if not os.access(ROOT, os.W_OK):
        raise SystemExit(f"export root is not writable: {ROOT}")

    from concurrent.futures import ThreadPoolExecutor
    EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix="export")
    recover_jobs()
    stop_event = threading.Event()
    threading.Thread(target=cleanup_loop, args=(stop_event,), daemon=True).start()

    def handle_signal(_signum, _frame):
        stop_event.set()
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    LOG.info("export worker %s listening on :%s, root=%s", WORKER_VERSION, PORT, ROOT)
    try:
        server.serve_forever()
    finally:
        stop_event.set()
        server.server_close()
        EXECUTOR.shutdown(wait=False, cancel_futures=True)


if __name__ == "__main__":
    main()
