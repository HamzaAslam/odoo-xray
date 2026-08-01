# Security notes — Odoo X-Ray

## What the extension can touch

As of **v2.0.0 the extension installs with no access to any website.** There are no
`host_permissions` and no static `content_scripts` in the manifest.

| Capability | Why | Risk |
|---|---|---|
| `optional_host_permissions` (requested at runtime, one host at a time) | an Odoo server can live on any domain (`localhost:8069`, `erp.acme.tld`, `*.odoo.com`), so the host is unknowable in advance | scoped to the hosts you explicitly enable; revocable in the options page or `chrome://extensions` |
| `activeTab` | when you click the toolbar icon, lets the panel read *that* tab's URL so it can offer to enable that host | temporary, only on click, no warning |
| `scripting` | registers the two content scripts for the hosts you enabled (`chrome.scripting.registerContentScripts`) | scripts only ever run on enabled hosts |
| `storage` | remembers the detected model + UI zoom | low — no secrets stored |
| `sidePanel` | the UI | none |
| MAIN-world content script | patches the page's `fetch` / `XMLHttpRequest` to read Odoo's own JSON-RPC calls | **only runs on hosts you enabled** — not on every site |

No `cookies` permission. No `webRequest`. No remote code, no `eval`, no inline
scripts (MV3 CSP). Nothing is sent anywhere except to the Odoo origin you are
already logged into.

## Session handling

The extension **never reads or stores your Odoo session**.

* `credentials: 'include'` tells the *browser* to attach the `session_id` cookie
  to requests aimed at the Odoo origin. The cookie value is never exposed to
  extension code (no `cookies` permission, `HttpOnly` cookie).
* `/web/session/get_session_info` is called once per origin. Its result
  (`uid`, `login`, `db`, `server_version`) lives in a JS variable in the side
  panel, is used for the version badge and the Access tab, is **never written to
  `chrome.storage`, never logged, and dies with the panel**.
* `chrome.storage.session` holds only `{model, viewId, origin, tabId}`. It is
  memory-backed, cleared when the browser closes, and (by MV3 default) is not
  readable from content scripts.
* Every request is same-origin with the Odoo server and read-only: `fields_get`,
  `search_read`, `read`, `get_views`, `has_access`. The extension never writes.

## Threats considered

**1. Spoofed model / origin (fixed in 1.2.0).**
The MAIN-world script hands its findings to the isolated content script via a
`CustomEvent` on `window`. That window belongs to the page, so *any* script on
the page — including a hostile one — can fire the same event. Mitigations:

* the payload is validated at three layers (regex `^[a-z0-9_]+(\.[a-z0-9_]+)+$`
  for the model, integer for the view id);
* the **origin is taken from `sender.origin` in the service worker**, which
  Chrome sets — not from the message body — so a page cannot point the panel at a
  third-party host;
* before any other RPC, the panel calls `get_session_info` and requires an
  Odoo-shaped answer (**origin gate**). A random site fails and receives no
  further requests.

Residual impact if someone still spoofs a model on their own site: the panel
issues read-only RPCs *to that site*, with that site's own cookies. Nothing
crosses an origin boundary; no Odoo data leaks.

**2. Over-broad URL matching (fixed in 1.2.0).**
1.0/1.1 used `url.includes('/web/dataset/call_kw')`, which also matches
`https://evil.tld/t?u=/web/dataset/call_kw` — an unrelated cross-origin request
whose body we would then parse. Now the URL is resolved and must be **same-origin
with the page** and have an **exact path prefix**.

**3. XSS from server-controlled strings.**
View names, arch XML, `domain_force`, group and module names all come from the
Odoo server and are rendered with `innerHTML`. Every interpolation goes through
`escHtml()` first; the search highlighter regex-escapes the query and only
re-inserts the already-escaped match. A compromised Odoo server could still feed
ugly strings, but not script.

**4. CSRF / write operations.** None — the extension only issues read methods.

## Blast radius (fixed in 2.0.0)

1.x shipped `host_permissions: <all_urls>`, so the RPC interceptor was installed on every
site you visited — inert there, but the grant was real. 2.0 removes it:

```json
"host_permissions": [],
"optional_host_permissions": ["http://*/*", "https://*/*"]
```

Content scripts are registered at runtime with `chrome.scripting.registerContentScripts()`,
with `matches` set to exactly the origins in `chrome.permissions.getAll()`. Revoking a host
(options page or `chrome://extensions`) fires `permissions.onRemoved`, which unregisters the
scripts for it. The extension therefore cannot read a site you have not explicitly enabled.

## Reporting a vulnerability

Email hamzaaslam38950@gmail.com. Please don't open a public issue for anything exploitable —
I'll credit you in the changelog once it's fixed.

## Read-only is enforced in code (2.4.0)

Before 2.4.0, "it never writes" was a property of what the panel happened to ask
for. The panel's RPC proxy in `content_script.js` would forward any `/web/*` POST
with an arbitrary body — including `call_kw` with `write` or `unlink`. That was
never reachable from a page (only the extension's own pages can message a content
script, and external messaging is not enabled), but a documented guarantee should
live in code rather than prose.

The proxy now enforces two allowlists:

```js
ALLOWED_PATHS = { '/web/dataset/call_kw', '/web/session/get_session_info' }
READ_METHODS  = { read, search_read, search_count, fields_get,
                  get_views, get_view, load_views, fields_view_get,
                  has_access, check_access_rights }
```

Anything else is rejected before a request is made. Adding a write method to
`READ_METHODS` is the only way to make this extension capable of writing to your
database, which makes it a one-line, visible change in any diff or store review.

## Host grants are per-host, not per-port

Chrome match patterns cannot contain a port, so granting access to an Odoo server
on `http://localhost:8069` necessarily grants `http://localhost/*` — every port on
that host. On a developer machine that includes any other local service you happen
to be running. This is a Chrome constraint, not a choice; if it matters, run Odoo
on a dedicated hostname and grant that instead. Grants are revocable at any time
from the extension's options page or `chrome://extensions`.
