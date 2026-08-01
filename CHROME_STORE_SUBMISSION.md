# Chrome Web Store submission

Copy-paste answers for the Developer Dashboard. Reviewers reject on missing or
vague permission justifications more often than on anything in the code.

## Package

Upload a zip of the extension **source only**. Exclude from the zip:

```
store/          promo images — uploaded through the dashboard, not shipped
docs/           demo gif
*.md            optional, but they bloat the package
```

`icons/` must stay. Verify the zip contains `manifest.json` at the **root**, not
inside a nested folder — that is the single most common upload rejection.

## Single purpose

> Odoo X-Ray shows Odoo developers the technical metadata behind the Odoo screen
> they are viewing: which views compose it, which access rules apply, what
> automations run on the model, and which server calls the page makes.

Keep this to one sentence about one job. A listing that describes two purposes
gets rejected.

## Permission justifications

**`sidePanel`** — The entire user interface is a side panel. It renders alongside
the Odoo tab so the developer can keep the record and its metadata on screen at
the same time.

**`storage`** — Stores three things locally: the model currently being inspected,
the current view id, and the user's chosen text size. Nothing else is persisted
and nothing is transmitted anywhere.

**`activeTab`** — Used for one thing. When the user clicks the toolbar icon, the
extension reads the URL of that tab so the side panel knows which host to offer
to enable. No content is read from the page under this permission.

**`scripting`** — Registers two content scripts on hosts the user has explicitly
enabled. One reads the Odoo web client's own requests to learn which model is on
screen (Odoo stopped putting the model in the URL); the other performs the
extension's read-only metadata requests from the page's own origin, which is
required because hosted Odoo rejects cross-origin third-party-cookie requests.

**`optional_host_permissions: http://*/*, https://*/*`** — Odoo is self-hosted
software; it can run on any hostname, so the set of possible hosts cannot be known
in advance. **Nothing is granted at install time** — the manifest has no
`host_permissions`, so the install prompt shows no site access. The user grants one
host at a time from the side panel, content scripts are registered only for granted
hosts via `chrome.scripting.registerContentScripts`, and revoking a host in the
options page unregisters them. This is the narrowest model Chrome allows for
software that can be installed on an arbitrary hostname.

## Data usage disclosures

Tick **"does not collect user data"**, and confirm all three certifications:

- Not sold to third parties
- Not used for any purpose unrelated to the single purpose
- Not used to determine creditworthiness or for lending

Basis: no analytics, no telemetry, no remote server, no ads, no `cookies`
permission. Every request goes to the user's own Odoo instance, from the user's own
authenticated session, and every response stays in the browser.

## Privacy policy URL

**Required** even when declaring no data collection. `PRIVACY.md` must be reachable
at a public URL before submission — the raw GitHub URL is acceptable:

```
https://github.com/HamzaAslam/odoo-xray/blob/main/PRIVACY.md
```

## Remote code

Declare **no remote code**. Everything executes from the package; there is no
`eval`, no `new Function`, no injected `<script src>`, and no CDN. This is worth
stating explicitly in the review notes — an extension that injects into pages gets
looked at for exactly this.

## Notes for the reviewer

> This extension injects a script into the page's MAIN world on hosts the user has
> explicitly enabled. This is unavoidable for its purpose: Odoo 17+ no longer puts
> the model name in the URL, so the only way to know which record the user is
> looking at is to observe the requests the Odoo web client already sends, and an
> isolated-world content script patches a different `window.fetch` than the page
> bundle uses. The injected script is read-only: it times requests and reads the
> model name from them. It never modifies request bodies, never modifies responses,
> and never reads record values. All metadata requests the panel makes are
> restricted by an allowlist to read-only ORM methods (`content_script.js`,
> `READ_METHODS`).

## Pre-submission checklist

- [ ] `manifest.description` ≤ 132 chars (was 263 before 2.4.0)
- [ ] `name` ≤ 45 chars
- [ ] version bumped and unique — a resubmitted zip with an existing version is rejected
- [ ] 128×128 icon present and not a placeholder
- [ ] at least one 1280×800 or 640×400 screenshot
- [ ] privacy policy URL live
- [ ] zip has `manifest.json` at root
- [ ] tested on a fresh profile: install → no site access prompt → enable one host → works
