# Validated PostgreSQL export

This tool exports a SQLite/libSQL database to a **validated PostgreSQL logical
dump**. It is the safe foundation for the future Download menu option.

> Status: standalone tool. It is **not wired into the panel Download button yet**.
> The UI/worker integration is Phase 2.5b and must be validated in staging first.

## Why this tool

A PostgreSQL download must not be a hand-edited SQLite dump. This tool uses:

1. a consistent SQLite snapshot (`sqlite3` backup API);
2. **pgloader** to load it into an isolated PostgreSQL container;
3. table row-count validation;
4. `pg_dump` to produce `.sql` and custom-format `.dump` files;
5. a second restore into a clean validation database with `ON_ERROR_STOP=1`.

If validation fails, dumps are marked `.unvalidated` and the tool exits non-zero
unless `--allow-partial` is used.

## Requirements

- Linux host with Docker.
- `python3`.
- `sha256sum`, `timeout`.
- Docker access to create temporary containers/network.

## Usage

```bash
chmod +x ./export-postgres.sh

./export-postgres.sh \
  --db-file /srv/libsqlite/backend/sqlite/projects/<project>/databases/<db>/dbs/default/data \
  --output-dir /srv/libsqlite/exports \
  --name insumosv1
```

Options:

```text
--db-file PATH          SQLite/libSQL file (required)
--output-dir PATH       Output directory (default: ./exports)
--name NAME             Output base name
--pg-image IMAGE        PostgreSQL image (default: postgres:16-alpine)
--pgloader-image IMAGE  pgloader image (default: dimitri/pgloader:v3.6.7)
--timeout SECONDS       pgloader timeout (default: 1800)
--allow-partial         Keep dumps when row counts differ
--keep                  Keep containers/network for debugging
```

## Output

```text
<name>.postgres.sql          Plain SQL dump (psql -f)
<name>.postgres.dump         Custom-format dump (pg_restore)
<name>.pgloader.log          pgloader output/warnings
<name>.manifest.txt          Source checksum, row counts, validation status
```

## Validation

- Source snapshot integrity: `PRAGMA integrity_check`.
- Target table list and row counts.
- Restore the plain dump into a second PostgreSQL database.
- Compare row counts again.
- Unsupported views/triggers/virtual tables are listed in the manifest.

The tool does **not** claim lossless conversion for every SQLite feature.

## Known limitations

- FTS5/virtual tables and their shadow tables are not exported.
- Triggers and views may not be recreated; they are reported.
- SQLite `AUTOINCREMENT`, `BLOB`, dates and booleans depend on pgloader's mapping.
- SQLite is dynamically typed; PostgreSQL is not. A value that does not fit the
  inferred column type can fail the load.
- Partial indexes, generated columns, `WITHOUT ROWID`, `STRICT` and collations
  need case-by-case validation.
- `pgloader` image and PostgreSQL image should be pinned and tested together.

## Security

- PostgreSQL container is on an isolated Docker network.
- No PostgreSQL port is published.
- Random database password.
- Temporary containers and network are removed on exit.
- No data is uploaded to third-party services.

## Integration plan

Before wiring this into the panel:

1. Test on a staging VPS with a copy of a real ERP database.
2. Verify row counts and common ERP queries in PostgreSQL.
3. Add a feature-flagged export worker/job (not synchronous HTTP).
4. Add Download options: SQLite, PostgreSQL `.sql`, PostgreSQL `.dump`.
5. Keep SQLite download as the fallback if PostgreSQL export fails.
6. Never enable it by default in production.

## Recommended staging smoke test

```bash
./export-postgres.sh --db-file ./test.db --output-dir ./out --keep
psql -v ON_ERROR_STOP=1 -d postgres -f ./out/test.postgres.sql
```

Compare table counts, constraints and a few representative queries before using
the dump in any real migration.
