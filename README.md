<h1 align="center">Odoo X-Ray</h1>

<p align="center">
  <b>See what the Odoo UI hides.</b><br>
  A Chrome side panel that explains any Odoo screen — the views behind it, who can access it,
  how its data connects, what runs when you save, and the requests it sends to the server.
</p>

<p align="center">
  <a href="CHROME_STORE_LINK"><img src="https://img.shields.io/chrome-web-store/v/YOUR_ID?label=Chrome%20Web%20Store"></a>
  <a href="CHROME_STORE_LINK"><img src="https://img.shields.io/chrome-web-store/users/YOUR_ID?label=users"></a>
  <img src="https://img.shields.io/badge/Odoo-14%20%E2%86%92%2019-blue">
  <img src="https://img.shields.io/badge/license-MIT-green">
</p>

<p align="center">
  <img src="docs/demo.gif" width="880" alt="Odoo X-Ray demo">
</p>

## What it is

Odoo X-Ray is a Chrome side panel for Odoo developers. Open any Odoo record, click the icon, and it
shows you the technical details behind that screen — details Odoo already has, but normally makes you
dig for through Developer Mode, the Technical menus, and the browser's network tab.

It reads only. It never changes your data — since 2.4.0 that is enforced by a
read-method allowlist in the code, not just promised in this file. See
[SECURITY.md](SECURITY.md).

## What it shows

| Tab | What it shows |
|---|---|
| **Fields** | Every relationship on the model (many2one / one2many / many2many): the related model, its database table, the inverse field, the join table for many2many, the **widget** rendering it on the form, and whether the field came from Odoo core, an OCA module, or custom code. |
| **Map** | The model's relationships drawn as an ER diagram. Click any related table to open that model in the panel. |
| **Views** | Every `ir.ui.view` that composes the view you're on — form, list, kanban, pivot, whichever is rendered — in the order Odoo applies them, with the owning module, external ID, base vs inherited (the rendered one marked **current**), group restrictions, and the exact XML each one changes. Filter by a field name to see only the views that touch it. |
| **Access** | The access rules (`ir.model.access`) and record rules (`ir.rule`) for the model, marked by whether they apply to you, plus your effective create/read/write/delete rights. Works for non-admin users. |
| **Triggers** | The automated actions, server actions (including contextual "cog-menu" actions bound to the model), crons, and SQL constraints that run on the model — each with its external ID. |
| **RPC** | A live log of the server calls the page makes as you use it: which method, on which model, how long it took, how many records came back. Button-triggered calls (`call_button`) are marked. It flags when the same call repeats many times (the N+1 pattern that slows a screen down). |

## When it's useful

- Finding which module's view is overriding a field you added.
- Seeing why a user can't read or edit a field — which access rule or record rule applies.
- Reading the sequence of server calls a screen makes, to find one that's slow or misbehaving
  (for example, tracking down a POS load call that's breaking a customization).
- Seeing what automations, crons, or constraints run on a model when a record changes.
- Understanding how a model connects to the rest of the database.

## Install

**Chrome Web Store:** [install here](CHROME_STORE_LINK)

**From source:**
```bash
git clone https://github.com/HamzaAslam/odoo-xray
# chrome://extensions → turn on Developer mode → Load unpacked → pick the folder
```

Open an Odoo screen and click the icon. The first time you use it on an Odoo instance, click
**Enable on this site** once.

## Works with

Odoo **14 → 19**, Community and Enterprise, on your own server or on Odoo.sh / SaaS.

Nothing is tied to one version. Where a method changed between versions, the tool tries the new one
and falls back to the old one:

| What changed between versions | How X-Ray handles it |
|---|---|
| `get_views` (v17+) replaced `fields_view_get` (v14–16) | tries the new one, falls back |
| `has_access` (v18+) replaced `check_access_rights` (older) | tries the new one, falls back |
| `groups_id` became `group_ids` on some models in v19 | detects which name exists and uses it |
| `ir.rule` / `ir.model.access` group links | resolved per server before reading |

Where a name is version-specific, X-Ray asks `fields_get` which name **this** server has
rather than branching on a version number. Version strings lie: a database mid-upgrade, a
backported module or a fork all report a version whose schema they do not actually have.

If your user doesn't have Technical access, the tabs still work as far as your permissions allow —
you get a note instead of a broken panel.

## How it works

Newer Odoo versions stopped putting the model name in the URL, so X-Ray detects what you're looking
at by watching the requests the Odoo web client already sends. Reading those requires a small script
running in the same context as the page. Every answer it shows is then a normal, read-only request
sent through the page you're already logged into — the same kind of call the Odoo UI makes itself.

Details, including the security model, are in [SECURITY.md](SECURITY.md).

## Privacy & security

- Read-only, enforced. The proxy carrying the panel's requests rejects any ORM method
  that is not a read. It reads metadata; it never writes to your database.
- No analytics, no telemetry, no servers of its own, no ads. Nothing leaves your browser.
- No `cookies` permission. Your session cookie is attached by the browser, as with any page; the
  extension can't read it.
- The only things it stores are the current model, view, and your zoom level.
- Granting a host grants every port on it — Chrome match patterns cannot carry a port.
  See [SECURITY.md](SECURITY.md).

Full threat model: [SECURITY.md](SECURITY.md) · Privacy policy: [PRIVACY.md](PRIVACY.md)

## Roadmap

- [ ] "Model" tab: the `_inherit` chain and which module added which method
- [ ] Copy-ready XPath generator (click a node → get the inheritance snippet)
- [ ] Firefox port
- [ ] A companion Odoo module, for people who can't install browser extensions

Bug reports are welcome — especially "it broke on my Odoo version". See the
[good first issues](../../labels/good%20first%20issue).

## Contributing

PRs welcome. Setup is three steps, no build and no dependencies — see
[CONTRIBUTING.md](CONTRIBUTING.md). If you're fixing something version-specific, mention which Odoo
version and edition you tested on.

## License

MIT © Hamza Aslam

*Not affiliated with, endorsed by, or sponsored by Odoo S.A. "Odoo" is a trademark of Odoo S.A.*
