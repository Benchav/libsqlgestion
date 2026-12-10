#!/usr/bin/env python3
"""End-to-end smoke test for the isolated export worker.

This is intentionally dependency-free and is run by CI after building the
worker image. It uploads a small SQLite database, waits for the worker to run
pgloader + pg_dump + both restore validations, and checks the downloaded
artifacts.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path


def request_json(url: str, token: str, *, method: str = "GET", body: bytes | None = None, headers: dict | None = None) -> dict:
    request = urllib.request.Request(url, data=body, method=method)
    request.add_header("x-export-token", token)
    for key, value in (headers or {}).items():
        request.add_header(key, value)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {error.code} from {url}: {detail[:2000]}") from error


def download(url: str, token: str) -> bytes:
    request = urllib.request.Request(url, method="GET")
    request.add_header("x-export-token", token)
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            return response.read()
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {error.code} from {url}: {detail[:2000]}") from error


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", required=True, help="Worker base URL, for example http://127.0.0.1:18099")
    parser.add_argument("--token", required=True)
    parser.add_argument("--db", required=True, type=Path)
    parser.add_argument("--timeout", type=int, default=300)
    args = parser.parse_args()

    source = args.db.read_bytes()
    digest = hashlib.sha256(source).hexdigest()
    base = args.url.rstrip("/")

    print(f"uploading {len(source)} bytes, sha256={digest[:16]}...")
    job = request_json(
        f"{base}/jobs",
        args.token,
        method="POST",
        body=source,
        headers={
            "content-type": "application/vnd.sqlite3",
            "content-length": str(len(source)),
            "x-export-database-id": "11111111-1111-4111-8111-111111111111",
            "x-export-database-name": "ci-export",
            "x-export-sha256": digest,
        },
    )
    job_id = str(job.get("jobId") or "")
    if not job_id:
        raise RuntimeError(f"worker did not return a job id: {job}")

    deadline = time.time() + args.timeout
    current: dict = {}
    while time.time() < deadline:
        current = request_json(f"{base}/jobs/{job_id}", args.token)
        print(f"status={current.get('status')} phase={current.get('phase')}")
        if current.get("status") in ("ready", "failed"):
            break
        time.sleep(2)

    if current.get("status") != "ready":
        raise RuntimeError(f"export did not become ready: {current.get('error') or current}")

    validation = current.get("validation") or {}
    for key in ("sourceIntegrity", "tables", "rowCounts", "sequences", "plainRestore", "customRestore"):
        if validation.get(key) in (False, "failed", None):
            raise RuntimeError(f"manifest validation missing or failed: {key}={validation.get(key)}")
    if not current.get("files"):
        raise RuntimeError("worker did not publish output files")
    warnings = current.get("warnings") or []
    if not any(item.get("code") == "unsupported-view" for item in warnings):
        raise RuntimeError("expected the unsupported-view warning in the manifest")
    if not any(item.get("code") == "sqlite-database-pragmas" for item in warnings):
        raise RuntimeError("expected the database pragma warning in the manifest")

    manifest = json.loads(download(f"{base}/jobs/{job_id}/download?format=manifest", args.token))
    if manifest.get("validation", {}).get("plainRestore") is not True:
        raise RuntimeError("manifest does not report a validated plain restore")
    if manifest.get("validation", {}).get("customRestore") is not True:
        raise RuntimeError("manifest does not report a validated custom restore")
    if manifest.get("source", {}).get("rows") != 3:
        raise RuntimeError(f"manifest row count mismatch: {manifest.get('source')}")

    sql = download(f"{base}/jobs/{job_id}/download?format=sql", args.token)
    if b"CREATE TABLE public.items" not in sql or b"COPY public.items" not in sql:
        raise RuntimeError("plain SQL dump does not contain the expected table/data")
    if b"public.items_id_seq" not in sql:
        raise RuntimeError("plain SQL dump does not contain the expected sequence")

    custom = download(f"{base}/jobs/{job_id}/download?format=dump", args.token)
    if not custom.startswith(b"PGDMP"):
        raise RuntimeError("custom dump does not look like a PostgreSQL archive")

    print(f"ok: job={job_id} sql={len(sql)} dump={len(custom)} warnings={len(warnings)}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:  # noqa: BLE001
        print(f"smoke test failed: {error}", file=sys.stderr)
        raise SystemExit(1)
