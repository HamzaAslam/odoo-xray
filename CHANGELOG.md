# Changelog

All notable changes to this project are documented here.
Format: [Keep a Changelog](https://keepachangelog.com/). Versioning: [SemVer](https://semver.org/).

## [2.4.4] — 2026-08-01

### Changed
- **The RPC monitor no longer logs X-Ray's own reads.** The panel proxies its
  requests through the page, so the page interceptor used to capture them —
  cluttering the monitor and, in edge cases, re-pointing the detected model at a
  metadata model (e.g. showing `base.view_view_form`). Internal requests now carry
  an `X-Odoo-Xray` header and are skipped by the interceptor (they're also no
  longer cloned/parsed, so they cost the page nothing). Read-only guarantee
  unchanged.

### Performance
- Views tab loads the module-origin map and group names in parallel instead of
  sequentially.

### Docs / repo
- Normalised leftover "Inspector" naming to "X-Ray" in UI strings and docs
  (internal event/guard identifiers left untouched). Added `.gitignore` and
  `scripts/pack.sh` (Web Store-ready zip, `manifest.json` at the root). README
  Views/Triggers rows updated for view-type awareness and contextual actions.

## [2.4.3] — 2026-08-01

### Fixed
- **Views tab only ever resolved the _form_ view.** On a kanban/list/pivot/…
  screen (e.g. the Inventory overview, a `stock.picking.type` kanban) it still
  showed the form chain. The content script now reads the rendered view type from
  the page DOM (`o_<type>_view` / `o_view_controller`, stable v14–19) and the tab
  resolves and composes _that_ type's inheritance instead. Falls back to `form`
  when the type can't be determined. Read-only; the new page message only reports
  a view-type string.

### Added
- **Separator between the base/current view and the inherited views.** A labeled
  `↳ inherited views` divider is inserted before the first extension row, so the
  rendered view is clearly set apart from the layers applied on top. The count now
  names the type ("N views compose this kanban view").

## [2.4.2] — 2026-08-01

### Changed
- **Views tab — base, inherited and current views are now distinguishable at a
  glance.** Each row carries a role glyph (`◆` base / `↳` inherited) with a
  matching colored left stripe (blue = base/primary, green = inherited/extension),
  and the rendered view is marked with a solid `★ current` badge next to its name
  instead of a small "rendered" tag. Colour is never the only cue — glyph and
  badge text carry the same information. Legend added to the stats bar.

## [2.4.1] — 2026-08-01

### Fixed
- **Fields tab — copy and cross-reference icons were swapped.** The clipboard
  control showed a page-forward glyph (`⎘`) and the "jump to Views" control
  showed the two-squares glyph (`⧉`) that reads as copy, so the copy icon looked
  like it redirected. Copy is now `⧉`, cross-reference is now `↗`. Behaviour
  (handlers) was already correct — only the glyphs changed.
- **Views tab — inherited views could be missing.** The descendant query filtered
  extension views by `['model', '=', model]`, but `ir.ui.view.model` is not a
  required field and inheriting views routinely leave it blank (or set a mixin
  model), so real inherited views were dropped. Descent is now purely by
  `inherit_id`, which already guarantees tree membership. External IDs and the
  rendered-view marker were already shown per row.

### Changed
- **Triggers tab — "not all server actions" shown.** `ir.actions.server` was
  matched on `model_id.model` only and everything but `usage = ir_actions_server`
  was dropped. The query now also matches `binding_model_id.model`, so
  contextual / cog-menu ("More") actions bound to this model appear (badged
  `contextual`); only `ir_cron` and `base_automation` backers are hidden, since
  they have their own sections. Read-only guarantee unchanged — no new RPC
  methods, still `search_read` / `fields_get` only.

## [2.4.0] — 2026-07-26

Correctness, performance and store-readiness pass. No new tabs.

### Fixed
- **Odoo 19 — Access tab could report a permissions problem that did not exist.**
  `ir.model.access` and `ir.rule` were the only reads in the extension that
  bypassed the `fields_get` version guard: the group links were hardcoded
  (`group_id`, `groups`). v19 renamed the `res.groups` m2m links across the `ir.*`
  family to the `_ids` convention. Both reads now resolve the field name per
  server, exactly like the Views tab already did, and normalise it internally.
- **Every read failure was rendered as "not readable for this user".** An
  `Invalid field` from a version rename looked identical to an access denial and
  sent people hunting ACLs that were fine. Failures now surface their real reason.
- **RPC monitor double-counted every call after a re-injection.** The MAIN-world
  interceptor had no idempotence guard, so pressing "Enable" twice wrapped
  `window.fetch` twice — three real calls appeared as six and tripped the N+1
  detector (threshold ≥5). Guarded, like the content script already was.
- **Reported durations included X-Ray's own JSON parse.** Timing is now captured
  at headers-received, so the monitor shows server time.
- **The detected model flipped on background traffic.** Bare `read`/`write`/
  `create`/`onchange` are needed for v14–16 detection but also fire constantly for
  `ir.*`, `bus.*`, `mail.*`, `res.users`. Those weak signals no longer re-point the
  panel; view methods, `web_read` and `web_save` (strong signals) still do — and
  still work if you genuinely navigate to a technical model.
- Caches keyed to one server (field schema, module authors, group names, resolved
  field names) are dropped when the panel switches Odoo instance.
- CSV download no longer revokes its object URL synchronously.

### Added
- **Widget column in the Fields tab.** Which JS widget renders each field, read
  from the *combined* form arch — i.e. what the client actually renders after
  every module has patched it, not what some base view declared. Exported to CSV
  along with an `on_form` flag.
- **`call_button` is intercepted.** Button-triggered server calls were completely
  invisible in the RPC monitor; they now appear with a `BTN` badge.
- **Read-only is enforced, not just documented.** The panel's RPC proxy previously
  forwarded any `/web/*` POST. It now has a path allowlist and a read-method
  allowlist; adding a write method is the only way to make X-Ray capable of
  writing, which makes that a visible diff in review.

### Changed
- Pause now stops work **on the page**, not just in the panel.
- Response bodies over 256 KB are timed and counted but not parsed. Cloning and
  parsing a multi-MB POS `load_data` on the page you are profiling distorts the
  thing being measured.
- Module origin badges say `unknown` instead of guessing `custom` when
  `ir.module.module` is unreadable — the static fallback list cannot cover
  Enterprise, so it was mislabelling Enterprise modules as custom.
- "YOUR ACCESS" is labelled *model ACL*. `has_access` is called on an empty
  recordset, so record rules are not folded into those chips; the `ir.rule` list
  below is the other half of the answer.
- `manifest.description` was 263 characters. The Chrome Web Store limit is 132.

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
