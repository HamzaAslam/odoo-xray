# Contributing

No build step, no dependencies. Clone it and go.

1. `git clone https://github.com/HamzaAslam/odoo-xray`
2. `chrome://extensions` → enable **Developer mode** → **Load unpacked** → pick the folder
3. Open your Odoo instance, click the X-Ray icon, click **Enable**
4. Edit a file → hit **reload** on the extension card → reopen the side panel

## What is most useful

The **version try-chains** are the fragile part — `get_views` vs `fields_view_get`,
`has_access` vs `check_access_rights`, `groups_id` vs `group_ids`. If something breaks,
the single most valuable bug report tells me:

- Odoo version (14 / 15 / 16 / 17 / 18 / 19) and Community or Enterprise
- whether you were logged in as an admin or a regular user
- the model, and the error shown in the panel

## PRs

One change per PR. Match the existing style (plain JS, no framework, no build).
Say which Odoo version you tested against in the PR body.

## Packaging a release

No build — just a zip with dev files stripped and `manifest.json` at the archive root:

```bash
scripts/pack.sh        # → dist/odoo-xray-<version>.zip
```

Bump `manifest.json` `version` and add a `CHANGELOG.md` entry in the same PR.

Good first issues are labelled [`good first issue`](../../labels/good%20first%20issue).
