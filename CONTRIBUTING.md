# Contributing

No build step, no dependencies, no bundler. Editing a file and reloading the
extension is the whole loop.

## Setup

```bash
git clone https://github.com/HamzaAslam/odoo-xray
# chrome://extensions → Developer mode → Load unpacked → select the folder
```

Then open an Odoo instance, click the toolbar icon, and click **Enable on this
site** once.

After editing:

- `panel.*` — close and reopen the side panel.
- `background.js` — press *Reload* on the extension card in `chrome://extensions`.
- `content_script.js` / `rpc_interceptor.js` — reload the **Odoo tab** (these are
  registered scripts; the extension reload alone does not re-inject them).

## Where things live

| File | World | Job |
|---|---|---|
| `background.js` | service worker | permission ↔ content-script sync, model relay, per-tab state |
| `rpc_interceptor.js` | MAIN | patches the page's `fetch`/`XHR`; model detection, RPC metadata, module-loader snapshot |
| `content_script.js` | ISOLATED | same-origin read-only RPC proxy, active view type + view-switch watcher, control relay |
| `panel.js` | extension page | all seven tabs |

The split is not stylistic. Odoo's bundle calls the *page's* `fetch`, so the
interceptor must run in the MAIN world; `chrome.*` is unreachable there, so
results cross into the isolated world by `CustomEvent`. Everything arriving from
that event is untrusted and re-validated.

## Rules that are not negotiable

**Read-only.** `content_script.js` holds two allowlists — `ALLOWED_PATHS` and
`READ_METHODS`. Every request the panel makes passes through them. Adding a
write method there is the only way to make X-Ray capable of writing, which is
deliberately a visible one-line diff in review. Don't.

**No version numbers in logic.** Odoo 14 → 19 differ in field and method names,
and a version string lies on a fork, a mid-upgrade database or a backported
module. Ask the server what it has instead:

```js
// ✅ resolve against THIS server
const gf = await resolveViewGroupsField();       // 'group_ids' | 'groups_id' | null

// ✅ try newest first, degrade silently
try { await callKw(model, 'has_access', [[], op]); }
catch { await callKw(model, 'check_access_rights', [op], { raise_exception: false }); }

// ⚠️ never
if (session.major >= 19) { /* … */ }
```

`existingFields()` / `safeSearchRead()` already do the `fields_get` guard; use
them for anything read out of an `ir.*` table.

**Degrade, don't throw.** Most users of this tool are not administrators. Every
tab must still render something useful when `ir.module.module`, `ir.model.fields`
or `ir.rule` is unreadable — and must say *why* it is empty. `trySearchRead`
preserves the failure reason precisely so an "Invalid field" from a version
rename is not reported as a permissions problem.

**Escape everything.** Panel rows are built with `innerHTML`; every interpolated
value goes through `escHtml()`, including `title` attributes and anything
originating from the database.

## Pull requests

- Say which Odoo **version and edition** you tested on. "18.0 Enterprise,
  on-prem" is enough.
- Version-specific fixes are the most valuable and the easiest to get wrong —
  cite the Odoo source you checked against (`addons/…/file.py`, branch `18.0`).
- Keep the comment style: explain *why*, and what broke before, not what the
  line does.
- One behaviour per PR.

Bug reports that just say "it broke on my Odoo version" are welcome — include
the version, the edition, the model, and whatever the panel did show.
