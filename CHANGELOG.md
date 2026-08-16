# Changelog

All notable changes to Odoo X-Ray. Dates are release dates; versions follow
[semver](https://semver.org/) loosely — the minor number moves when a tab or a
capability is added, the patch number when behaviour is corrected.

## [2.8.6]

Bug-fix release. One behaviour changed, nothing else touched.

### Fixed

- **Odoo Enterprise modules were still badged "custom" on some deployments.**
  2.8.3 matched the author against a hardcoded spelling of `Odoo S.A.`, so a
  server whose manifests spell it any other way still had its whole Enterprise
  tree called third-party — `sale_subscription` on Odoo SaaS being the reported
  case. Guessing the spelling was the wrong approach. `base`, `web` and `mail`
  are Odoo's own on every deployment there has ever been, so X-Ray now **reads
  their author column and treats that string as this server's Odoo author**,
  exactly as it already asks `fields_get` which field names this server has
  rather than branching on a version number. Learned per server, dropped with
  the other per-server caches.
- Secondary rule for the same class of failure: an author beginning with `Odoo`
  **combined with** the `OEEL-1` licence is Odoo's. Neither signal alone is
  enough — an integrator may be called "Odoo Partner Ltd", and Odoo tells App
  Store authors they may ship OEEL-1 modules — so both are required, and the
  2.8.1 protection against swallowing integrators is unaffected.

## [2.8.5]

Bug-fix release. No new permissions, no new requests, no schema changes.

### Fixed

- **The Views tab listed fewer inherited views than Odoo does.** On
  `product.product_template_kanban_view` Odoo's own *Inherited Views* tab shows
  four children; X-Ray showed two. The traversal filtered the search with
  `mode = 'extension'` — correct for composition (the reference is explicit:
  "the current view's children **with mode extension** are looked up, and their
  inheritance specs are applied"), but a child with `mode = 'primary'` was
  dropped without a word, so it looked like rows were missing. Primary children
  are now fetched and listed, marked **primary · not applied here** with a
  dashed stripe: Odoo builds a *separate* view from them, opened by their own
  action. They are deliberately not descended into — their own extensions apply
  to them, not to what is on screen. "Why isn't my inherited view showing up?"
  is now answered in the list instead of by its absence.
- **Views hidden by the `inactive` filter were hidden silently.** The count line
  reported only what survived the filter, so an inactive child was
  indistinguishable from one that does not exist. The line now reads
  `N views compose this kanban view · N primary (not applied) · N inactive
  hidden`, and the no-results state says how many inactive views would match.
- Inheritance targets (`xpath` / `position=`) are now shown for primary children
  as well — they carry inheritance specs too, applied to the parent to build
  their own arch.

## [2.8.4]

Bug-fix release. No new permissions, no new requests, no schema changes.

### Fixed

- **The panel did not follow a view switch inside the same action.** Open a
  product kanban, click a card, and the Views tab kept showing the kanban's
  inheritance chain while a form was on screen — with the Fields *Widget*
  column reading widgets off that same stale arch. Nothing announced the
  switch: the model is unchanged, and the webclient does not re-issue
  `get_views` because it already holds every arch of the action, so no RPC
  fires and `send()` in the content script deduped what little did. The
  content script now watches the action manager for a controller swap
  (`childList` on `.o_action_manager` only — the controller root is a direct
  child on every version 14–19, so none of the subtree churn from rendering
  records reaches the observer) and reports the new type, debounced, only when
  it actually changes.
  - Only the two view-type-keyed caches are dropped. Map, Access and Triggers
    are model-level and are left alone, so a switch costs at most one
    `get_views`.
  - The first report after attach names the type already in use and is
    therefore a no-op — the switch is compared against what the panel holds,
    not merely against the previous report.
  - While the panel is pinned to a model reached through the Map, page
    navigation is ignored, as it already is for model changes.
- `loadViews()` now coalesces: a switch landing mid-load no longer races the
  request in flight, it queues one re-run so the tab settles on the type that
  is really on screen. `ensureArchWidgets()` got the same treatment — an older
  arch can no longer overwrite the state a newer call already claimed.

## [2.8.3]

Bug-fix release. No new permissions, no new requests, no schema changes.

### Fixed

- **Odoo Enterprise modules were badged "custom".** The author classifier ended
  in a bare `return 'custom'`, so any module whose author string was not
  literally "Odoo S.A." was declared third-party — including the many Enterprise
  addons (`sale_subscription` among them) that ship without an `author` key at
  all. Absence of evidence is not evidence of custom. The chain now reads:
  OCA → `Odoo S.A.` as a whole comma-separated token (so
  `"Odoo S.A., Someone"` is core, while `"Odoo Partner Ltd"` stays custom) →
  a named third party (which always beats a licence, since App Store authors
  may publish `OEEL-1`/`OPL-1` modules) → with no author at all, an odoo.com
  website or the `OEEL-1` licence → otherwise **`unknown`**, never `custom`.
- **Modules missing from `ir.module.module` were badged "custom" too.** The map
  was built from `state = 'installed'` only, so a module sitting in
  `to upgrade` / `to install` mid-deploy fell out of it and hit the same
  `|| 'custom'` default. The map now covers every row, and a miss is `unknown`.
- Origin badges (Fields and Trace) now show the evidence in their tooltip —
  `module — kind · author: … · licence: …` — so a wrong verdict can be
  diagnosed without opening Settings › Apps.
- **"Could not resolve a kanban view for this model."** Two causes, both fixed:
  - The view type came from the page DOM even when the panel was **pinned** to a
    model reached through the Map. The kanban on screen then belonged to a
    different model, and asking for a kanban on the pinned one resolved nothing.
    While pinned, the panel inspects the form view, which every model has.
  - The resolver threw away the server's reason and always blamed `ir.ui.view`
    access. `get_views` refuses for unrelated reasons — it raises *No default
    view of type 'kanban' for model X* when the model has no kanban (unlike
    form/list/search, kanban has no default generator), and returns `id = False`
    when Odoo generated the arch instead of reading a view record. The real
    message is now kept, `ir.ui.view` is queried directly as a last resort with
    Odoo's own matching rule (`model`, `type`, `mode = primary`, lowest
    priority), and if the type genuinely has no view the tab falls back to the
    form view with a note rather than showing an error.

### Known limitation

- The RPC interceptor still captures a view id only for **form** views, so for
  other types the panel resolves the model's *default* view of that type. An
  action that pins a specific `view_id` may therefore mark a different view as
  ★ current.

## [2.8.2]

Bug-fix release. No new permissions, no new requests, no schema changes.

### Fixed

- **The Trace filters did not compose.** The three toggles (`issues only`,
  `core`, `custom patches`) were evaluated with early returns, so only one of
  them ever decided a row. `custom patches` hard-coded `kind !== 'core'` and
  then returned, which made `core` a no-op beside it: ticking `core` added
  nothing to the list and unticking it removed nothing — the framework's own
  patches were unreachable in every combination. `issues only` returned before
  the core fold for the same reason. The filters are now one predicate:
  `issues` and `patches` narrow the set (and AND together, as before), then
  `core` applies **inside** what they left. `patches` therefore means "modules
  that apply `patch()`", with framework patches folded away until `core` is
  ticked — so the checkbox is relabelled `patches`.
- The "+N core framework modules hidden — show" line was suppressed whenever a
  restrictive filter was on, i.e. exactly when the hidden rows were the ones
  the user was looking for. It now appears whenever core rows were folded.

### Unchanged

- Failures are still never folded away, whatever `core` says, and neither is the
  addon that owns the model being inspected (on Enterprise that addon is often
  core itself).

## [2.8.1] — 2026-08-08

Bug-fix release. No new permissions, no new requests, no schema changes.

### Fixed

- **Many2many table and column names were wrong about half the time.** When
  `ir.model.fields` is unreadable (any user without Settings › Technical) the
  Fields tab falls back to Odoo's naming convention. Odoo builds the implicit
  relation table from the **alphabetically sorted** table pair —
  `'%s_%s_rel' % tuple(sorted([model._table, comodel._table]))` — but X-Ray
  concatenated in declaration order. `sale.order.line.tax_id` was reported as
  `sale_order_line_account_tax_rel` instead of `account_tax_sale_order_line_rel`.
  The guess is now sorted, the implicit `column1`/`column2` are shown too, and a
  self-referential m2m (which cannot use an implicit name at all) prints nothing
  rather than a table that does not exist.
- **The Widget column assumed a form view.** The Views tab had been view-type
  aware since 2.6, but the widget lookup still asked for the `form` arch. On a
  list, kanban or pivot every row read "not on form". It now reads the arch of
  the view actually on screen and labels itself accordingly.
- **Errors were written into the wrong pane.** "This origin does not answer like
  an Odoo server" always went to the Fields pane. On Access, Views, Triggers,
  Map or Trace the user saw a blank tab with no explanation. Each pane now
  renders its own empty state.
- **The Map lost your place.** Clicking through the ER diagram re-pointed the
  panel, until the next strong RPC from the page (a chatter load, a form reload,
  an autosave) threw it back to the page's own model and wiped the back-history.
  Map navigation now **pins** the panel; the pin is shown in the header and
  released by going back to the root model or clicking it.
- **Two Odoo tabs fought over the panel.** The detected model lived in a single
  global session key, so with prod and staging open at once the panel followed
  whichever tab last fired an RPC — mixing two servers' schemas. Model state is
  now stored per tab, and the panel ignores updates from tabs it was not opened
  from.
- **Module origin badges called integrators "core".** The author heuristic ended
  in a bare `author.includes('odoo')`, so "Odoo Partner Ltd", "ACME — Odoo
  integrator" and similar all classified as core — hiding the exact module you
  opened X-Ray to find. The core match is now anchored to the whole author
  string (`Odoo`, `Odoo S.A.`, `Odoo SA`), OCA is checked first, and `website`
  is only consulted when there is no author at all.
- **Search highlighting mangled HTML entities.** Searching `amp`, `quot` or `lt`
  matched inside an escaped entity and rendered as `&amp;` with a `<mark>` in
  the middle of it.
- Cached "Technical access unavailable" warnings persisted across a switch to a
  different server; they are cleared with the rest of the per-server caches.
- CSV export now records the view type it read widgets from, and flags whether
  m2m storage names were read from `ir.model.fields` or derived from the
  convention (`m2m_names_source`).

### Added

- `CHANGELOG.md` (this file) and `CONTRIBUTING.md`, which the README already
  linked to.

## [2.8.0]

- Trace tab: JS patch detection via `@web/core/utils/patch` in loader deps,
  addon grouping, npm-scope handling for `@odoo/*`.

## [2.7.0]

- Trace tab: read the client module loader (`window.odoo.loader` on v17+,
  `odoo.__DEBUG__` on v14–16) — load order, failed and stuck modules.

## [2.6.0]

- Views tab follows the rendered view type (form / list / kanban / …) instead of
  always resolving a form.
- Triggers tab: contextual (cog-menu) server actions via `binding_model_id`.

## [2.4.0]

- Read-only enforced in code: path and ORM-method allowlists in the RPC proxy.
- RPC monitor: idempotent injection, duration measured at headers-received,
  large bodies no longer parsed, `call_button` captured, pause honoured on the
  page instead of only in the panel.

## [2.0.0]

- No host access at install time. Hosts are granted one at a time at runtime and
  content scripts are registered to match.

## [1.2.0]

- Origin taken from `sender.origin` rather than the message body; strict
  same-origin + exact-path matching for intercepted URLs; origin gate via
  `get_session_info` before any other request.
