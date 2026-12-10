# Database Diagrams

LibSQLite includes a read-only database diagram workspace for SQLite and libSQL databases.

The feature is intentionally designed for production safety:

- It reads table and foreign-key metadata through the same `GET /databases/:id/schema` endpoint used by Studio.
- It never runs DDL or DML against the managed database.
- It never reads table rows.
- It stores diagram layouts in the browser, not in the control plane or the managed database.
- It requires no backend migration and no additional permissions.

## Open the workspace

Use either entry point:

- **Studio → Diagrams tab** in the left sidebar, next to Tables and Views. The canvas opens in the main Studio area.
- Database detail → **Diagrams** for the dedicated full-screen workspace.

The standalone route is:

```text
/databases/:id/diagrams
```

Deep links to the embedded Studio view use:

```text
/databases/:id/studio?tab=diagram&diagram=<diagramId>
```

In the embedded view, **Details** opens the inspector as a drawer. **Full screen** expands the same diagram workspace to the entire viewport and requests native browser fullscreen when available. Use the **X / Exit** button or `Esc` to return to Studio. Both the embedded and dedicated views share the same local diagrams and layouts.

## What it shows

- Tables and views as draggable cards.
- Column names, types, `NULL` indicators, primary keys, and foreign keys.
- Declared foreign-key relationships with cardinality and optionality.
- Referenced tables that are outside the diagram (the inspector offers **Add related**).
- Resolved and unresolved foreign keys.

SQLite does not expose foreign-key constraint names or unique indexes through the schema endpoint used by this read-only view. Unique detection in this version is based on primary keys, so a one-to-one relationship backed only by a `UNIQUE` index may appear as many-to-one.

## Layouts and storage

Each layout is stored under:

```text
libsqlite.diagrams.v1:<userId>:<databaseId>
```

in `localStorage` for the current browser and account.

This means:

- Layouts are per browser profile.
- They are not shared between users or devices.
- Clearing browser storage removes them.
- Use **Manage → Export JSON** to back them up or move them.
- **Manage → Import JSON** merges imported diagrams with new IDs and names, so existing diagrams are not overwritten.

The layout limit is 30 diagrams per database, 500 tables per diagram, and 512 KB per layout. These limits protect the browser and keep the workspace responsive.

## Actions

- **New** creates a named diagram with all tables, selected tables, or an empty canvas.
- **Add tables** changes the tables included in the current diagram. It never deletes tables from the database.
- **Arrange** runs a Dagre auto-layout in the selected direction (`LR` or `TB`).
- **Detail level** switches between standard, keys only, names only, and headers only.
- **Notation** switches between crow's foot and SQL Server / SSMS markers.
- Use the mouse wheel to zoom toward the cursor. Drag to pan.
- The zoom HUD shows the current percentage, slider, zoom in/out, fit, and 100% reset.
- Keyboard shortcuts: `+` / `-` zoom, `0` or `F` fit, `1` returns to 100%.
- Search jumps directly to a matching table and centers it at a readable zoom.
- Double-click a table to zoom to it. Use the chevron in the table header to collapse or expand it.
- Right-click a table for focus, zoom, fit relationships, related tables, collapse, Studio, and remove actions.
- Select a table or relationship to inspect columns, keys, cardinality, and referential actions.
- **Export** supports complete-diagram PNG at native resolution, current-view PNG, clipboard image, print/PDF, and layout JSON. The full diagram export includes every table and relationship, not only the visible area.

## Schema drift

Each diagram stores the schema fingerprint it was created with. When the database schema changes:

- Missing tables stop rendering, but their saved positions are preserved.
- New tables appear in the Add tables picker.
- A non-blocking banner explains the change.
- **Acknowledge** updates the stored fingerprint without changing the layout.

## Permissions and protections

- Viewing requires `databases.read` and project/database access.
- If `blockReads` is enabled, the schema request fails with the same protection error as Studio.
- Saving a local layout is browser-only and does not require `databases.write`.

## Deployment and rollback

This feature is frontend-only:

1. Back up the current frontend image or commit.
2. Build with `cd frontend && npm ci && npm run test`.
3. Rebuild only the frontend container.
4. Verify the diagram workspace on each database.
5. To roll back, redeploy the previous frontend image.

No control-plane migration, backend restart, database change, or data migration is required.

## Limitations

- Read-only: tables, columns, and foreign keys cannot be changed from the canvas.
- Diagram layouts are not server-side and are not audited.
- View dependencies are not available in SQLite; views are rendered as nodes without relationship edges.
- Layouts are not collaboratively edited. Two browser tabs can overwrite each other's local changes.
- Referential actions are displayed from the FK declaration; SQLite enforcement still depends on `PRAGMA foreign_keys` for each connection.
