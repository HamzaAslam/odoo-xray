# Privacy Policy — Inspector for Odoo

**Last updated: 14 July 2026**

**Inspector for Odoo does not collect, store, transmit, share or sell any user data.**

## What the extension does

Inspector for Odoo is a developer tool. When you enable it on an Odoo instance, it
reads technical metadata about the record you are looking at (fields, views, access
rules) and displays it in a side panel.

## Data collection

**None.** Specifically, the extension does not collect:

- personally identifiable information
- health, financial or payment information
- authentication information (passwords, tokens, cookies)
- personal communications
- location
- browsing history or web activity
- keystrokes, clicks or any analytics

There is no server. There is no telemetry. There is no analytics SDK. There are no ads.
No data ever leaves your browser except the requests your browser already makes to your
own Odoo server.

## Network requests

All requests go to the Odoo instance **you explicitly enabled**, from your own browser,
using your existing login session. They are read-only:

`fields_get`, `search_read`, `read`, `get_views` / `fields_view_get`,
`has_access` / `check_access_rights`, `get_session_info`.

The extension never creates, writes, or deletes anything in Odoo.

## Your Odoo session

The extension has **no `cookies` permission** and never reads your session cookie. Your
browser attaches the cookie to same-origin requests; the cookie value is not visible to
extension code.

`get_session_info` returns your user id, login, database name and Odoo version. This is
held in memory to display the version badge and your effective permissions. It is
**never written to disk, never logged, and discarded when the panel closes.**

## Local storage

`chrome.storage` holds only:

- the model name and view id detected on the page (session storage, cleared when the browser closes)
- your UI text-size preference (local storage)

## Site access

The extension installs with **no access to any website**. You grant access to one Odoo
host at a time from the side panel or the options page, and you can revoke it at any time
from the options page or `chrome://extensions`.

## Remote code

The extension executes no remote code. All logic ships in the package.

## Changes

Any change to this policy will be published in this file in the public repository.

## Contact

hamzaaslam38950@gmail.com · https://github.com/HamzaAslam/odoo-inspector/issues
