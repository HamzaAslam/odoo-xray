# Chrome Web Store — submission pack

Everything below is copy-paste ready. Fields map 1:1 to the Developer Dashboard.

---

## 0. Before you upload (30 min)

| # | Task | Why it matters |
|---|---|---|
| 1 | Register at [chrome.google.com/webstore/devconsole](https://chrome.google.com/webstore/devconsole) — **one-time $5 fee**, pay with a card | no account, no listing |
| 2 | Verify your email + set a **publisher display name** ("Hamza Aslam") | shown on the listing; unverified publishers get a warning badge |
| 3 | Push the repo public and get the **PRIVACY.md URL** | the store *requires* a hosted privacy policy URL |
| 4 | Take **3 real screenshots** at 1280×800 (see §4) | at least one is mandatory |
| 5 | Upload `store/odoo-xray-store-2.0.0.zip` | manifest must be at the ZIP root — it is |

**Privacy policy URL** (works immediately once the repo is public):
```
https://github.com/HamzaAslam/odoo-xray/blob/main/PRIVACY.md
```

---

## 1. Store listing fields

**Item name** (max 75 — do not put "Odoo" first-word-trademark-style; descriptive use is fine):
```
Odoo X-Ray
```

**Summary / short description** (max 132 chars — this is what shows in search results):
```
See which module overrides your Odoo view. Inspect fields, view inheritance, ACLs and record rules. Odoo 14-19.
```

**Category:** `Developer Tools`
**Language:** English

**Detailed description** (paste as-is):
```
Odoo X-Ray is a developer tool that explains the Odoo form you are looking at.

You add a field in XML. It doesn't render. Somewhere among the many views composing that
form, one is overriding your XPath — and finding which one normally means Developer Mode,
Edit View, noting external IDs, and cross-referencing modules by hand.

Inspector answers it in a side panel, next to the record.

VIEWS
• Every ir.ui.view composing the current form, in real resolution order (the same
  priority, id order Odoo itself uses when combining inherited views)
• The module that owns each view, its external ID, primary vs extension, priority
• Group restrictions and active=False views — the silent reasons an XPath never applies
• The exact XPath targets each view patches
• Filter by a field name to see only the views that touch it

ACCESS
• ir.model.access rows and ir.rule domains for the current model
• Flagged by whether they actually apply to YOU
• Your effective read / write / create / unlink on the model — works for non-admin users too

FIELDS
• Every many2one / one2many / many2many: comodel, PostgreSQL table, inverse field,
  many2many join table and FK columns
• Whether each field came from core Odoo, an OCA module, or a custom module
• CSV export

COMPATIBILITY
Odoo 14 through 19, Community and Enterprise, on-premise, Odoo.sh or SaaS. No version is
hard-coded: calls whose signatures changed across versions (get_views vs fields_view_get,
has_access vs check_access_rights) are handled with fallbacks.

PRIVACY AND PERMISSIONS
• Installs with NO access to any website. You enable one Odoo host at a time, from the panel.
• No analytics, no telemetry, no ads, no remote code, no servers.
• Read-only: the extension never creates, writes or deletes anything in Odoo.
• No "cookies" permission. Your Odoo session is never read by the extension.
• Open source (MIT), with a published threat model:
  https://github.com/HamzaAslam/odoo-xray

Not affiliated with, endorsed by, or sponsored by Odoo S.A. "Odoo" is a trademark of Odoo S.A.
```

---

## 2. Privacy tab (this is where extensions get stuck — fill it exactly)

**Single purpose** (one sentence, they check it against the code):
```
Display technical metadata — relational fields, view inheritance order, access rules — about
the Odoo record currently open in the user's browser tab.
```

**Permission justifications** — one per permission, verbatim:

| Permission | Justification to paste |
|---|---|
| `sidePanel` | The extension's entire user interface is a side panel. |
| `storage` | Stores the model name and view id detected on the current page, and the user's text-size preference. No personal data is stored. |
| `scripting` | Used to register the two content scripts (JSON-RPC observer and relay) on the Odoo hosts the user has explicitly enabled, via chrome.scripting.registerContentScripts. Scripts never run on hosts the user has not enabled. |
| `activeTab` | Used only when the user clicks the toolbar icon: it lets the extension read the URL of that one tab, so the panel can offer to enable Inspector for that specific Odoo host. |
| **Host permissions** (`http://*/*`, `https://*/*`, declared as **optional**) | Odoo is self-hosted, so its domain cannot be known in advance — it may be erp.company.com, an odoo.sh subdomain, or localhost. The extension therefore declares these as OPTIONAL host permissions and requests access to ONE host at a time, only after the user clicks "Enable" for that host. On an enabled host it reads the Odoo web client's own JSON-RPC calls to detect which model and view the user is looking at, and makes read-only RPC calls (fields_get, search_read, read, get_views, has_access) to that same origin to display the metadata. Nothing is written, and no data leaves the browser. |
| Remote code | **No, I am not using remote code.** All logic is contained in the package. |

**Data usage — tick nothing.** Then certify all three:
- ☑ I do not sell or transfer user data to third parties, outside of the approved use cases
- ☑ I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- ☑ I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:** `https://github.com/HamzaAslam/odoo-xray/blob/main/PRIVACY.md`

> **Why this listing should sail through:** the package has *zero* install-time host
> permissions. Reviewers flag `<all_urls>` at install; optional-at-runtime host access with a
> visible user consent step is the pattern they explicitly recommend.

---

## 3. Distribution

- **Visibility:** Public
- **Regions:** All
- **Pricing:** Free
- **Mature content:** No

---

## 4. Graphic assets

| Asset | Spec | Status |
|---|---|---|
| Store icon | 128×128 PNG | ✅ `icons/icon128.png` |
| Screenshots | **1280×800** PNG or JPEG, 1–5 of them | ⚠️ **you must capture these — see below** |
| Small promo tile | 440×280 PNG | ✅ `store/promo-small-440x280.png` |
| Marquee promo tile | 1400×560 PNG (optional, needed for featuring) | ✅ `store/marquee-1400x560.png` |

### Screenshots to capture (in order — the first one is the thumbnail)

Open a real Odoo instance (a `sale.order` form on a demo DB with at least one custom module) and
capture the browser window with the panel open, at 1280×800:

1. **Views tab** — the full inheritance list, ideally with one custom module visible in orange.
   *This is the money shot. Make it #1.*
2. **Access tab** — the `YOUR ACCESS` bar showing `R ✓ W ✗ C ✗ U ✗`, with a record rule below.
3. **Fields tab** — the M2O/O2M/M2M table with origin badges.

Tip: if the window isn't exactly 1280×800, capture larger and crop — the store rejects
off-spec dimensions. Add a one-line caption burned into the top of each image (e.g. *"Every
view composing this form, in the order Odoo applies them"*) — captioned screenshots convert
meaningfully better than raw ones.

---

## 5. Upload & review

1. Dashboard → **New item** → upload `odoo-xray-store-2.0.0.zip`
2. Fill in §1–§4 above
3. **Submit for review**
4. Typical wait: **1–3 days**. Extensions with host permissions can hit a manual review of up to
   ~2–3 weeks — the optional-permissions design is precisely what keeps you out of that queue.
5. You'll get an email on approval. The store URL becomes:
   `https://chromewebstore.google.com/detail/<your-item-id>`
6. Put that ID into the README badges:
   `https://img.shields.io/chrome-web-store/users/<ITEM_ID>`

### If it gets rejected

The three usual causes, and the answers:

| Rejection | Fix |
|---|---|
| "Requesting but not using permission X" | You use all four. Point at the file: `scripting` → `background.js` `syncContentScripts()`; `activeTab` → `background.js` `action.onClicked`. |
| "Description/screenshots don't match functionality" | Make sure screenshot #1 shows the panel working in Odoo, not a mockup. |
| "Privacy policy missing/insufficient" | The repo must be **public** before you submit, or the URL 404s and it's an instant reject. |

Reply to the rejection email with the specific file and line. Re-review is usually fast.

---

## 6. Post-publish (same day)

- [ ] Add the store badge + link to the README (top)
- [ ] Add the store link to the GitHub repo's **About → Website** field
- [ ] Tag the GitHub release `v2.0.0` and attach `odoo-xray-store-2.0.0.zip`
- [ ] Upload `store/social-preview-1280x640.png` to Settings → Social preview
- [ ] Add the ⭐ nudge in the panel footer, linking to the repo with `?utm_source=extension`
- [ ] Then, and only then, run the launch sequence in `LAUNCH_PLAYBOOK.md`
