# Changelog

All notable changes to this project are documented here.
Format: [Keep a Changelog](https://keepachangelog.com/). Versioning: [SemVer](https://semver.org/).

## [2.3.1] — 2026-07-18

### Changed
- **Renamed to Odoo X-Ray** (display name, side panel + options UI, package slug;
  `homepage_url` now points at `/odoo-xray` — rename the GitHub repo to match).

### Fixed
- Map/ERD now reflows when the side panel is widened: the entity columns grow to
  fill the extra width (still scrolling horizontally when the panel is narrow),
  instead of staying a fixed size with empty space.

## [2.3.0] — 2026-07-18

### Added
- **RPC monitor tab.** A live, ORM-aware view of the `call_kw` traffic the page
  makes: `model.method`, duration (color-coded), record count and status, with
  **N+1 detection** (methods fired ≥5× are flagged). Record/pause, clear and filter.
  Fed by the existing MAIN-world interceptor → content script → panel; metadata
  only, nothing persisted. Works on all versions 14–19.

### Changed
- **Map is now a true 2-column ER diagram.** The current model renders as an entity
  "table" listing its relational columns; target models are entity boxes in a second
  column; **SVG bezier connectors** link each FK column to its table, coloured by
  cardinality and highlighted on hover. Scrolls horizontally in the narrow panel;
  connectors recompute on resize/zoom. Target boxes stay clickable to hop.

### Fixed
- Map navigation selector (`.erd-target` → `.erd-tbox`) and a stray brace introduced
  while refactoring `ensureTabLoaded`; RPC tab now has its own refresh path.

## [2.2.1] — 2026-07-18

### Changed
- **Map is now an ER diagram.** The current model renders as an entity "table"
  (title bar with DB table name + a PK row), and each relation is drawn as a
  connected target-table box (`field → target` with a dashed connector, coloured by
  cardinality). Target tables stay clickable to hop the panel.
- **Triggers now show external IDs.** Every automation, server action, cron and SQL
  constraint lists its `module.name` external ID + record id with a copy button, so
  the record is easy to locate in code or the database.

## [2.2.0] — 2026-07-18

### Added
- **Triggers tab — model side-effects in one place.** Consolidates what fires on
  the current model: `base.automation` (automated actions), standalone
  `ir.actions.server`, `ir.cron` (scheduled actions) and `ir.model.constraint`
  (SQL constraints that reject writes). Answers "what happens when I create/write/
  unlink this record, and what will bounce my write" without hunting five
  Technical menus. Read-only; degrades per-source on access denial.
- **Map tab — clickable relationship graph.** Current model at the top, its
  M2O / O2M / M2M neighbours as chips. Click a linked model to re-point the panel
  straight at it (no browser navigation); a "back" button walks the hop history.

### Changed
- New `safeSearchRead` helper: intersects wished fields with `fields_get` before
  reading, so schema drift across 14→19 (e.g. `base.automation`'s action link)
  never throws "Invalid field" — same defence that would have pre-empted the v19
  `groups_id` bug. `loadFields` refactored to share `ensureFields` with the Map.

### Notes
- `base.automation` / `ir.cron` link names differ across versions; the reads are
  guarded and degrade rather than guess. `@api.constrains` and `onchange` Python
  methods are intentionally out of scope (not introspectable via RPC).

## [2.1.0] — 2026-07-18

### Changed
- **Reskin: flat, boxed, classical, minimal.** Sharp corners (radius 0), a single
  framed window, spreadsheet-style gridlines on the Fields table, boxed segmented
  tabs, a restrained one-accent palette (relation-type hues kept for scanning).
- Light by default; a matching flat-dark theme auto-applies on dark-mode OS via
  `prefers-color-scheme`. Palette lives entirely in `:root` tokens — swap those to
  retheme.
- Options page reskinned to match.

## [2.0.1] — 2026-07-18

### Fixed
- **Hosted Odoo (\*.odoo.com, runbot, saas) wrongly reported "This origin does not
  answer like an Odoo server, or you are logged out."** The panel's RPC/session
  requests ran on the `chrome-extension://` origin, i.e. cross-origin + a
  third-party-cookie context that hosted Odoo rejects (CORP, 3p-cookie blocking,
  CORS). localhost tolerated it; hosted instances did not. All RPCs are now proxied
  through the content script, which runs **same-origin on the Odoo page** — no CORS,
  first-party session cookie, identical behaviour everywhere.
- **Odoo 19: `Invalid field 'groups_id' on 'ir.ui.view'`.** v19 renamed
  `ir.ui.view.groups_id` → `group_ids`. The Views tab now resolves the field name per
  server via `fields_get` (14–18 → `groups_id`, 19 → `group_ids`) and normalises it.

### Changed
- `content_script.js` is guarded against double-injection and gained an `ODOO_RPC`
  proxy (same-origin `/web/*` POST only).

## [2.0.0] — 2026-07-14

### Changed — BREAKING (permissions)
- The extension now installs with **zero site access**. Host access is requested per Odoo
  instance from the side panel, and content scripts are registered dynamically for that
  host only (`chrome.scripting.registerContentScripts`).
- `host_permissions` and static `content_scripts` removed from the manifest.

### Added
- Options page to list, add and revoke enabled Odoo hosts.
- Permission gate screen in the side panel ("Enable on this site").

## [1.2.0] — 2026-07-14

### Added
- **Views tab** — every `ir.ui.view` composing the current form in real resolution order
  (`priority, id`), with owning module, external ID, primary/extension, group restrictions,
  `active=False`, and the XPath targets each view patches. Filter by field name.
- **Access tab** — `ir.model.access` and `ir.rule` for the model, flagged by whether they
  apply to the current user, plus effective CRUD (`has_access` / `check_access_rights`).
- Odoo server version badge in the header.
- A−/A+ text size control, persisted.
- Origin badges now distinguish **core / OCA / custom** using `ir.module.module` authors.

### Fixed (security)
- URL matching in the RPC interceptor was a substring test (`url.includes('/web/dataset/call_kw')`),
  which also matched unrelated cross-origin URLs. Now requires same-origin + exact path prefix.
- The `CustomEvent` bridge from the MAIN world is page-spoofable; model names and view ids are
  now validated at every layer, and the origin is taken from `sender.origin` (Chrome-set) rather
  than from the message body.
- Added an origin gate: the panel verifies the host answers like an Odoo server before issuing
  any further RPC.

### Changed
- Bigger type scale, zebra rows, one fewer column (DB table folded under the comodel).

## [1.0.1] — 2026-07-12
- Initial release: relational field inspector (M2O / O2M / M2M) with comodel, DB table,
  inverse field and module origin.
