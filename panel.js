/**
 * Odoo X-Ray — panel.js   (v2.8.6)
 *
 * Seven tabs, all driven by the model detected by content_script/rpc_interceptor:
 *   Fields   — relational fields (M2O/O2M/M2M) + comodel, DB table, inverse,
 *              rendering widget, origin module
 *   Map      — the same relations drawn as an ER diagram, click-through
 *   Views    — every ir.ui.view composing the CURRENT view type, in RESOLUTION
 *              ORDER, with owning module, xpath targets and group restrictions
 *   Access   — ir.model.access + ir.rule for the model, plus the current user's
 *              EFFECTIVE CRUD (answers "why can't I edit this")
 *   Triggers — base.automation / ir.actions.server / ir.cron / SQL constraints
 *   RPC      — live call_kw + call_button monitor with N+1 detection
 *   Trace    — snapshot of the client JS module loader (load order, patches,
 *              failed / stuck modules)
 *
 * Version policy (Odoo 14 → 19): nothing is assumed, and nothing branches on a
 * version NUMBER. Every call or column whose name changed is resolved against
 * THIS server (fields_get) or tried newest-first and degraded silently:
 *   get_views (v17+)          → fields_view_get (v14–16)
 *   has_access (v18+)         → check_access_rights (v14–17)
 *   res.users.groups_id (≤18) → group_ids (v19)
 * Server version is read from /web/session/get_session_info and shown in header.
 */

'use strict';

// ── DOM ─────────────────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);

const elModel      = $('current-model');
const elServerVer  = $('server-version');
const elAlert      = $('alert');
const elLoading    = $('loading');
const elLoadingMsg = $('loading-msg');
const btnRefresh   = $('btn-refresh');
const btnCopyModel = $('btn-copy-model');
const btnUnpin     = $('btn-unpin');

// fields pane
const elStatsBar    = $('stats-bar');
const elCount       = $('field-count');
const elOriginSplit = $('origin-split');
const elTableWrap   = $('table-wrap');
const elBody        = $('fields-body');
const elFieldsEmpty = $('fields-empty');
const elFieldsMsg   = $('fields-empty-msg');
const btnExport     = $('btn-export');
const searchInput   = $('search');
const typeChips     = document.querySelectorAll('.type-chips input[type=checkbox]');

// views pane
const elViewSearch  = $('view-search');
const elShowInactive = $('show-inactive');
const elViewsStats  = $('views-stats');
const elViewsCount  = $('views-count');
const elViewsList   = $('views-list');
const elViewsEmpty  = $('views-empty');
const elViewsMsg    = $('views-empty-msg');

// access pane
const elAccessEff   = $('access-eff');
const elEffChips    = $('eff-chips');
const elEffUser     = $('eff-user');
const elAccessWrap  = $('access-wrap');
const elAclList     = $('acl-list');
const elRuleList    = $('rule-list');
const elAclCount    = $('acl-count');
const elRuleCount   = $('rule-count');
const elAccessEmpty = $('access-empty');
const elAccessMsg   = $('access-empty-msg');

// map pane
const elMapBack  = $('map-back');
const elMapWrap  = $('map-wrap');
const elMapEmpty = $('map-empty');
const elMapMsg   = $('map-empty-msg');

// triggers pane
const elTrigWrap  = $('trig-wrap');
const elTrigEmpty = $('trig-empty');
const elTrigMsg   = $('trig-empty-msg');

// rpc monitor pane
const elRpcRecord = $('rpc-record');
const elRpcClear  = $('rpc-clear');
const elRpcSearch = $('rpc-search');
const elRpcStats  = $('rpc-stats');
const elRpcCount  = $('rpc-count');
const elRpcHot    = $('rpc-hot');
const elRpcWrap   = $('rpc-wrap');
const elRpcEmpty  = $('rpc-empty');

// trace pane (JS module loader)
const elTraceRefresh = $('trace-refresh');
const elTraceSearch  = $('trace-search');
const elTraceIssues  = $('trace-issues-only');
const elTraceShowCore = $('trace-show-core');
const elTracePatches = $('trace-patches-only');   // all patch() modules (core foldable)
const elTraceCustomPatches = $('trace-custom-patches');   // patches from non-core modules only
const elTraceStats   = $('trace-stats');
const elTraceCount   = $('trace-count');
const elTraceWrap    = $('trace-wrap');
const elTraceEmpty    = $('trace-empty');
const elTraceMsg      = $('trace-empty-msg');

// permission gate
const elGate      = $('gate');
const elGateTitle = $('gate-title');
const elGateMsg   = $('gate-msg');
const elGateHost  = $('gate-host');
const elTabs      = document.querySelector('.tabs');
const btnEnable   = $('btn-enable');
const btnReload   = $('btn-reload');
const btnOptions  = $('btn-options');

// ── State ───────────────────────────────────────────────────────────────────
let ctx = { model: null, origin: null, viewId: null, tabId: null };
let tabCtx = { tabId: null, origin: null };   // tab the toolbar icon was clicked on
let activeTab = 'fields';

let allFields = [];
let activeTypes = new Set(['many2one', 'one2many', 'many2many']);
let extrasAvailable = true;
let extrasWarned = false;

let viewsData = null;    // [{id,name,mode,priority,active,groups_id,arch,targets,module,xmlid,depth,isCurrent}]
let viewsViewType = 'form';   // the view type the Views tab resolved (form/list/kanban/…)
let viewsLoading = false;     // one loadViews() at a time; a request during a load coalesces
let viewsReloadPending = false;
let pageViewType = null;      // view type last reported by the page (see onPageViewType)
let widgetsStale = false;     // the Widget column was read from a view type no longer on screen
let traceData = null;    // { ok, order[], modules[], stats } from the JS module loader
let accessData = null;   // {acls, rules, eff, uid, login}
let triggersData = null; // {auto, srv, cron, con} — each array | null (not readable)
let mapRendered = false;
let modelHistory = [];   // model names, for the Map "back" button
let pinnedModel = false; // true while the user is exploring from the Map (see setPinned)
let erdRedraw = null;    // recompute ERD connector lines, or null
let _erdObserver = null;

// RPC monitor
let rpcLog = [];         // ring buffer of {ts, model, method, dur, recs, status}
let rpcRecording = true;
let _rpcRenderQueued = false;
const RPC_MAX = 400;
let session = null;      // {uid, login, version, major}
let moduleKind = null;   // Map<module, 'core'|'oca'|'custom'|'unknown'> — from ir.module.module, else false
let moduleMeta = null;   // Map<module, {author, license}> — evidence behind the badge, for tooltips
let groupNames = new Map();
let myGroupIds = new Set();

// Fallback only — used when ir.module.module is not readable (needs Settings access).
const CORE_MODULES = new Set([
  'base','web','web_editor','web_tour','mail','bus','im_livechat',
  'auth_signup','auth_totp','auth_ldap','portal','payment','delivery',
  'sale','sale_management','sale_stock','sale_crm','purchase','purchase_stock',
  'account','account_payment','account_accountant','stock','stock_account',
  'product','crm','project','project_todo','hr','hr_expense','hr_timesheet',
  'mrp','website','website_sale','calendar','contacts','note','utm','digest',
  'mass_mailing','sms','point_of_sale','maintenance','helpdesk','documents','sign',
]);

// ── Utils ───────────────────────────────────────────────────────────────────
const MODEL_RE = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;

const modelToTable = (m) => (m ? m.replace(/\./g, '_') : '');

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Wrap query hits in <mark>. `html` is ALWAYS the output of escHtml(), so it
 * contains entities (&amp; &lt; &quot;) as literal text. Substituting straight
 * into it meant a search for "amp" / "quot" / "lt" landed inside an entity and
 * produced `&<mark>amp</mark>;`, which renders as broken text. Split on
 * entities and only substitute in the segments between them.
 */
function highlight(html, query) {
  if (!query) return html;
  const re = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  return String(html)
    .split(/(&[a-zA-Z]+;|&#\d+;)/g)          // capture → odd indices are entities
    .map((seg, i) => (i % 2 ? seg : seg.replace(re, '<mark>$1</mark>')))
    .join('');
}

const copyText = (t) => navigator.clipboard.writeText(t || '').catch(() => {});

const copyBtn = (text, title = 'Copy') =>
  `<button class="copy-btn" data-copy="${escHtml(text)}" title="${escHtml(title)}">⧉</button>`;

function showAlert(msg, type = 'error') {
  elAlert.textContent = msg;
  elAlert.className = `alert alert-${type}`;
  elAlert.classList.remove('hidden');
  if (type !== 'error') setTimeout(() => elAlert.classList.add('hidden'), 4000);
}
const hideAlert = () => elAlert.classList.add('hidden');

function setLoading(on, msg = 'Loading…') {
  elLoadingMsg.textContent = msg;
  elLoading.classList.toggle('hidden', !on);
}

// ── RPC ─────────────────────────────────────────────────────────────────────
/**
 * All Odoo requests are proxied through content_script.js, which runs on the
 * Odoo PAGE. A fetch from there to the page's own origin is SAME-ORIGIN: no
 * CORS, first-party session cookie. Doing the fetch here (chrome-extension://
 * origin) instead is cross-origin + a third-party-cookie context, which hosted
 * Odoo (*.odoo.com / runbot: CORP, 3p-cookie blocking, CORS) rejects — that was
 * the "This origin does not answer like an Odoo server" bug. localhost happened
 * to tolerate it; hosted instances do not.
 */
/**
 * (Re)inject BOTH page scripts into a tab — the MAIN-world RPC interceptor and
 * the ISOLATED-world relay. Idempotent on the page (rpc_interceptor guards on
 * window.__odooXrayRpcPatched, content_script on window.__odooInspectorRelay),
 * so calling it repeatedly is safe and cheap.
 *
 * ⚠️ Why BOTH, not just the relay: on Odoo 17+ the MAIN-world interceptor is the
 * ONLY source of model detection, the RPC monitor and view-switch signals. A tab
 * already open when the host was granted from the OPTIONS page (that path only
 * registers scripts for FUTURE loads, unlike enableSite), or when the extension
 * was reloaded/updated (the injected relay's chrome.* is then invalidated), keeps
 * a missing or stale interceptor — so the panel showed stale results until a full
 * page reload. Re-injecting both here lets such a tab self-heal without that
 * manual refresh. Each injection is isolated so one failing (MAIN already patched,
 * or the tab briefly unreachable) never blocks the other.
 */
async function injectScripts(tabId) {
  if (!tabId) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['rpc_interceptor.js'], world: 'MAIN' });
  } catch { /* already patched, or host not scriptable — the relay below still helps */ }
  try {
    // world defaults to ISOLATED — matches the registered content script.
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content_script.js'] });
  } catch { /* already present, or the page is not reachable */ }
}

/** POST a JSON-RPC envelope to `path` on the Odoo page, via the content script.
 *  Returns the parsed JSON body; throws on transport/HTTP failure. */
async function pageRpc(path, body) {
  const tabId = ctx.tabId || tabCtx.tabId;
  if (!tabId) throw new Error('No Odoo tab to send the request through.');
  const message = { type: 'ODOO_RPC', origin: ctx.origin, path, body };

  let resp;
  try {
    resp = await chrome.tabs.sendMessage(tabId, message);
  } catch {
    // No receiver yet (page loaded before the host was granted, or SPA nav).
    // Inject the page scripts once, then retry.
    try {
      await injectScripts(tabId);
      resp = await chrome.tabs.sendMessage(tabId, message);
    } catch {
      throw new Error('Could not reach the Odoo page — reload the tab and try again.');
    }
  }
  if (!resp) throw new Error('Empty response from the Odoo page — reload the tab.');
  if (!resp.ok) throw new Error(resp.error || 'Request failed on the page.');
  return resp.data;
}

/** Which view type is rendered on the page right now (form/list/kanban/…).
 *  Read from the page DOM by the content script; null → caller defaults to form. */
async function activeViewType() {
  const tabId = ctx.tabId || tabCtx.tabId;
  if (!tabId) return null;
  try {
    const resp = await chrome.tabs.sendMessage(tabId, { type: 'ODOO_ACTIVE_VIEW', origin: ctx.origin });
    return resp?.ok ? (resp.viewType || null) : null;
  } catch {
    return null;
  }
}

/**
 * The view type the panel should inspect for ctx.model.
 *
 * ⚠️ activeViewType() reads the PAGE. That only describes ctx.model while the
 * panel is following the page. Once the user pins a model (Map click, see
 * setPinned) the kanban or list on screen belongs to a different model, and
 * asking for that type on the pinned model resolves nothing — which is how
 * "Could not resolve a kanban view for this model" appeared on models that were
 * never on screen. When pinned, inspect the form view, which every model has.
 */
async function currentViewType() {
  if (pinnedModel) return 'form';
  return (await activeViewType()) || 'form';
}

async function callKw(model, method, args = [], kwargs = {}) {
  const json = await pageRpc('/web/dataset/call_kw', {
    jsonrpc: '2.0', method: 'call', id: Date.now(),
    params: { model, method, args, kwargs },
  });
  if (json?.error) {
    throw new Error(json.error?.data?.message || json.error?.message || 'RPC error');
  }
  return json?.result;
}

const searchRead = (model, domain, fields, kw = {}) =>
  callKw(model, 'search_read', [], { domain, fields, ...kw });

/**
 * Version-proof search_read. Model schemas drift across Odoo 14→19 (e.g.
 * base.automation's action link, res.users.groups_id → group_ids), so instead
 * of hardcoding a field list we ask fields_get which of the wished fields exist
 * on THIS server and read only those — no "Invalid field" errors on any version.
 * Returns null when the model can't be introspected at all (no access).
 */
const _fieldsCache = new Map();
async function existingFields(model, wish) {
  const key = `${model}|${wish.join(',')}`;
  if (_fieldsCache.has(key)) return _fieldsCache.get(key);
  let present = null;
  try {
    const fg = await callKw(model, 'fields_get', [wish], { attributes: ['type'] });
    present = new Set(Object.keys(fg || {}));
  } catch { present = null; }
  _fieldsCache.set(key, present);
  return present;
}

async function safeSearchRead(model, domain, wish, kw = {}) {
  const present = await existingFields(model, wish);
  if (present === null) return null;                 // model not readable
  const fields = wish.filter((f) => present.has(f));
  if (!fields.length) fields.push('display_name');   // display_name always exists
  return searchRead(model, domain, fields, kw);      // rule/ACL denial → caller catches
}

/**
 * safeSearchRead that never throws and PRESERVES the reason it failed.
 *
 * The old code wrapped these reads in `.catch(() => null)` and rendered every
 * failure as "not readable for this user". An `Invalid field` from a version
 * rename then looked like a permissions problem and sent people hunting ACLs
 * that were fine. For a diagnostic tool that is the worst possible failure mode.
 *
 * Returns {rows, err}: rows === null means nothing was read, err says why.
 */
async function trySearchRead(model, domain, wish, kw = {}) {
  try {
    const rows = await safeSearchRead(model, domain, wish, kw);
    if (rows === null) {
      // safeSearchRead returns null only when fields_get on the model failed — and
      // existingFields() swallows that error for its cache, so the reason was lost
      // and EVERY failure read "not readable for this user". Re-probe once to
      // recover WHY: an HTTP 404/403 (a reverse proxy or WAF blocking the
      // ir.model.access / ir.rule endpoints on a hardened/SaaS deployment) is NOT
      // a permissions problem, and calling it one sent admins hunting ACLs that
      // were fine — exactly the failure mode this function exists to prevent.
      try {
        await callKw(model, 'fields_get', [['id']], { attributes: ['type'] });
        return { rows: null, err: `${model} is not readable for this user` };
      } catch (e2) {
        return { rows: null, err: `${model}: ${e2?.message || String(e2)}` };
      }
    }
    return { rows, err: null };
  } catch (e) {
    return { rows: null, err: e?.message || String(e) };
  }
}

/**
 * SECURITY — session handling.
 *
 * The panel never reads, stores or transmits the Odoo session. It has no
 * "cookies" permission: the browser attaches the session cookie to same-origin
 * requests because of `credentials: 'include'`, and the cookie is never visible
 * to this code. get_session_info returns uid / login / db / server_version — kept
 * in a local variable for the header badge and the Access tab, never written to
 * chrome.storage, never logged, dropped when the panel closes.
 *
 * It doubles as an ORIGIN GATE: the model name reaching us can be spoofed by a
 * hostile page (see content_script.js), so before issuing any other RPC we
 * require the origin to answer like a real Odoo server. A random site fails this
 * and gets no further requests.
 */
let sessionOrigin = null;

async function fetchSession() {
  const json = await pageRpc('/web/session/get_session_info', {
    jsonrpc: '2.0', method: 'call', id: Date.now(), params: {},
  });
  const r = json?.result;
  if (!r || typeof r !== 'object') throw new Error('not an Odoo endpoint');

  const version = r.server_version || (r.server_version_info || []).slice(0, 2).join('.');
  if (!version && r.uid === undefined) throw new Error('not an Odoo endpoint');

  return {
    uid: r.uid,
    login: r.username || r.name || '',
    version: version || '?',
    major: parseInt(version, 10) || null,
  };
}

/** true only if ctx.origin really is an Odoo server we're logged into. */
async function ensureOdoo() {
  if (session && sessionOrigin === ctx.origin) return true;
  try {
    session = await fetchSession();
    sessionOrigin = ctx.origin;
    elServerVer.textContent = session.version;
    elServerVer.title = `Odoo ${session.version} · uid ${session.uid}`;
    return true;
  } catch {
    session = null;
    sessionOrigin = null;
    elServerVer.textContent = '—';
    return false;
  }
}

/**
 * author/website/licence → 'core' | 'oca' | 'custom' | 'unknown'.
 *
 * 2.8.1 ended this chain with a bare `return 'custom'`, so ANY module whose
 * author string was not literally "Odoo S.A." was declared custom — including
 * every Odoo Enterprise addon that ships without an `author` key in its
 * manifest (sale_subscription, most of the Enterprise tree). Absence of
 * evidence is not evidence of custom: with nothing to go on we now say
 * 'unknown' and the badge says so.
 *
 * Order matters:
 *   1. OCA first — its modules routinely co-credit Odoo S.A. for the port.
 *   2. Odoo S.A. as a WHOLE comma/slash-separated token. 2.8.1 anchored the match
 *      to the entire string to stop `includes('odoo')` swallowing "Odoo Partner
 *      Ltd"; splitting on commas and slashes keeps that protection while accepting
 *      the common "Odoo S.A., Someone Else" and "Camptocamp / Odoo" co-credits.
 *   3. A named third party wins over any licence signal — Odoo explicitly tells
 *      App Store authors they may publish OEEL-1/OPL-1 extensions, so a licence
 *      must never override a real author.
 *   4. Only with NO author at all do we fall back to weak signals: an odoo.com
 *      website, or OEEL-1 (Odoo Enterprise Edition License v1.0, the licence on
 *      the Enterprise tree).
 */
const OCA_AUTHOR_RE = /(odoo community association|\(oca\)|^oca$|^oca,)/;
const ODOO_SA_RE = /^odoo(\s+s\.?\s?a\.?)?$/;      // one token; commas split off first
const ODOO_PREFIX_RE = /^odoo\b/;
const ODOO_ENTERPRISE_LICENSES = new Set(['OEEL-1']);

/**
 * ⚠️ Rule 2 above matched a hardcoded spelling of "Odoo S.A.", and a deployment
 * whose manifests spell it any other way still had its whole Enterprise tree
 * labelled custom (sale_subscription on Odoo SaaS, reported twice). Guessing the
 * spelling is the wrong approach: `base`, `web` and `mail` are Odoo's own on
 * every deployment there has ever been, so whatever THEY declare as author IS
 * this server's Odoo author string. Read it, don't guess it.
 *
 * Learned per server; a third party would have to claim `base`'s own author
 * string to inherit 'core' from this, which is not an accident.
 */
const ODOO_ANCHOR_MODULES = ['base', 'web', 'mail'];
let odooAuthorTokens = new Set();

// Co-authors are separated by a comma OR a slash in real manifests —
// "Odoo S.A., Someone" and "Camptocamp / Odoo" (sale_subscription on Enterprise)
// are both co-credits. Splitting on both surfaces the Odoo token so an
// Odoo-co-authored Enterprise module is not mislabelled 'custom'. Each sub-token
// is still exact-matched below, so an integrator like "Odoo Partner Ltd" (no
// separator) stays one token and stays custom — the 2.8.1 protection is intact.
const authorTokens = (author) => String(author || '').toLowerCase()
  .split(/[,/]/).map((t) => t.trim()).filter(Boolean);

function classifyModuleAuthor(author, website, license) {
  const a = String(author || '').toLowerCase().trim();
  const w = String(website || '').toLowerCase().trim();
  const lic = String(license || '').trim();
  const enterprise = ODOO_ENTERPRISE_LICENSES.has(lic);

  if (OCA_AUTHOR_RE.test(a) || w.includes('github.com/oca')) return 'oca';

  const authors = authorTokens(a);
  if (authors.some((t) => ODOO_SA_RE.test(t) || odooAuthorTokens.has(t))) return 'core';
  // "Odoo …" plus Odoo's OWN Enterprise licence. Neither alone is enough — an
  // integrator may be called "Odoo Partner Ltd", and Odoo tells App Store
  // authors they may ship OEEL-1 modules — but together they are Odoo's.
  if (enterprise && authors.some((t) => ODOO_PREFIX_RE.test(t))) return 'core';
  if (authors.length) return 'custom';               // a real third party said so

  if (/^(https?:\/\/)?(www\.)?odoo\.com/.test(w)) return 'core';
  if (enterprise) return 'core';
  return 'unknown';                                  // ⚠️ never guess 'custom' here
}

/** module → 'core' | 'oca' | 'custom' | 'unknown'. ir.module.module is
 *  group_system-gated; falls back to the static list above when unreadable.
 *  Every column is read through safeSearchRead, so a version missing one of
 *  them just drops it instead of erroring. */
async function loadModuleKinds() {
  if (moduleKind !== null) return moduleKind;
  try {
    // No `state = 'installed'` filter any more. A module legitimately sits in
    // 'to upgrade' / 'to install' mid-deploy, and those rows fell out of the
    // map — where kindOf()'s old `|| 'custom'` then mislabelled them. Reading
    // every row costs one extra page of a table that is a few thousand rows at
    // worst, and it is cached per server.
    const rows = await safeSearchRead('ir.module.module', [],
      ['name', 'author', 'website', 'license']);
    if (rows === null) { moduleKind = false; moduleMeta = null; return moduleKind; }

    // Calibrate against this server BEFORE classifying anything.
    odooAuthorTokens = new Set();
    const byName = new Map(rows.map((r) => [r.name, r]));
    for (const m of ODOO_ANCHOR_MODULES) {
      const a = String(byName.get(m)?.author || '').toLowerCase().trim();
      if (!a || OCA_AUTHOR_RE.test(a)) continue;      // unauthored, or a forked base
      for (const t of authorTokens(a)) odooAuthorTokens.add(t);
    }

    const map = new Map();
    const meta = new Map();
    for (const r of rows) {
      map.set(r.name, classifyModuleAuthor(r.author, r.website, r.license));
      meta.set(r.name, { author: r.author || '', license: r.license || '' });
    }
    moduleKind = map;
    moduleMeta = meta;
  } catch {
    moduleKind = false;   // not readable
    moduleMeta = null;
  }
  return moduleKind;
}

/**
 * ir.module.module is group_system-gated, so for most non-admin users — i.e. most
 * of this tool's audience — the author map is unavailable and we fall back to a
 * static list of well-known core modules. That list cannot be exhaustive, so a
 * miss is reported as 'unknown', never as 'custom': a wrong label is worse than
 * no label, because it hides the exact module the user opened X-Ray to find.
 */
function kindOf(mod) {
  if (moduleKind && moduleKind.size) return moduleKind.get(mod) || 'unknown';
  return CORE_MODULES.has(mod) ? 'core' : 'unknown';
}

/** What the server actually said about a module — shown in badge tooltips so a
 *  wrong badge can be diagnosed without opening Settings › Apps. */
function moduleEvidence(mod) {
  if (!moduleMeta) return mod;
  const meta = moduleMeta.get(mod);
  if (!meta) return `${mod} — no ir.module.module row`;
  return `${mod} — ${kindOf(mod)} · author: ${meta.author || '(none)'} · licence: ${meta.license || '(none)'}`;
}

const originTitle = (modules) => String(modules || '')
  .split(',').map((m) => m.trim()).filter(Boolean)
  .map(moduleEvidence).join('\n');

const originsVerified = () => !!(moduleKind && moduleKind.size);

function getOriginInfo(modules) {
  if (!extrasAvailable) return { label: 'n/a', cls: 'badge-unknown', isCustom: false };
  if (!modules) return { label: '?', cls: 'badge-unknown', isCustom: false };
  const mods = modules.split(',').map((m) => m.trim()).filter(Boolean);
  if (!mods.length) return { label: '?', cls: 'badge-unknown', isCustom: false };

  const nonCore = mods.filter((m) => kindOf(m) !== 'core');
  if (!nonCore.length) return { label: 'core', cls: 'badge-core', isCustom: false };

  const kinds = new Set(nonCore.map(kindOf));
  const cls = kinds.has('unknown') ? 'badge-unknown'
    : (kinds.size === 1 && kinds.has('oca')) ? 'badge-oca'
    : 'badge-custom';
  return { label: nonCore.join(', '), cls, isCustom: true };
}

// ══ TAB: FIELDS ═════════════════════════════════════════════════════════════

/**
 * Implicit many2many storage names, for when ir.model.fields is not readable
 * (which is most non-admin users — exactly the people who cannot go and check).
 *
 * Odoo's default, unchanged from the old `_sql_names` through fields.py today:
 *   relation = '%s_%s_rel' % tuple(sorted([model._table, comodel._table]))
 *   column1  = '%s_id' % model._table
 *   column2  = '%s_id' % comodel._table
 *
 * ⚠️ The pair is SORTED ALPHABETICALLY. Up to 2.8.0 this concatenated in
 * declaration order, so the guess was wrong whenever the comodel's table sorted
 * first — e.g. sale.order.line.tax_id is `account_tax_sale_order_line_rel`, not
 * `sale_order_line_account_tax_rel`. Roughly half of all fields were wrong.
 *
 * A self-referential m2m cannot use the implicit name at all (Odoo asserts
 * tables[0] != tables[1] and the field must declare `relation=`), so return
 * null rather than print a table that cannot exist.
 */
function m2mGuess(model, comodel) {
  const t1 = modelToTable(model);
  const t2 = modelToTable(comodel);
  if (!t1 || !t2 || t1 === t2) return null;
  return {
    table: `${[t1, t2].sort().join('_')}_rel`,
    column1: `${t1}_id`,
    column2: `${t2}_id`,
  };
}

const typeBadge = (t) => ({
  many2one: '<span class="type-badge m2o">M2O</span>',
  one2many: '<span class="type-badge o2m">O2M</span>',
  many2many: '<span class="type-badge m2m">M2M</span>',
}[t] || escHtml(t));

function extraHtml(f) {
  const tags = [];
  if (f.type === 'many2one') {
    if (f.required) tags.push('<span class="tag tag-req">required</span>');
    if (f.readonly) tags.push('<span class="tag tag-ro">readonly</span>');
    if (f.domain && f.domain !== '[]' && f.domain !== 'False') {
      const d = typeof f.domain === 'string' ? f.domain : JSON.stringify(f.domain);
      tags.push(`<span class="tag tag-dom" title="${escHtml(d)}">domain</span>`);
    }
  } else if (f.type === 'one2many') {
    if (f.relation_field) {
      tags.push(`<span class="tag tag-inv" title="inverse many2one on comodel">↩ ${escHtml(f.relation_field)}</span>`);
    }
    if (f.required) tags.push('<span class="tag tag-req">required</span>');
  } else if (f.type === 'many2many') {
    const g = m2mGuess(ctx.model, f.relation);
    const GUESS_TIP = 'Odoo naming convention (tables sorted alphabetically). '
      + 'The stored name needs Settings › Technical to read, and a field that '
      + 'declares relation= explicitly will differ.';

    if (f.relation_table) {
      tags.push(`<span class="tag tag-tbl" title="join table">⊕ ${escHtml(f.relation_table)}</span>`);
    } else if (g) {
      tags.push(`<span class="tag tag-tbl tag-auto" title="${escHtml(GUESS_TIP)}">⊕ ~${escHtml(g.table)}</span>`);
    }

    if (f.column1 && f.column2) {
      tags.push(`<span class="tag tag-col" title="FK columns">${escHtml(f.column1)} / ${escHtml(f.column2)}</span>`);
    } else if (g) {
      tags.push(`<span class="tag tag-col tag-auto" title="${escHtml(GUESS_TIP)}">~${escHtml(g.column1)} / ${escHtml(g.column2)}</span>`);
    }
  }
  return tags.join('');
}

function renderFields() {
  if (!allFields.length) return showFieldsEmpty('No relational fields on this model.');

  const q = searchInput.value.trim().toLowerCase();
  const rows = allFields.filter((f) => {
    if (!activeTypes.has(f.type)) return false;
    if (!q) return true;
    return `${f.name} ${f.string || ''} ${f.relation || ''}`.toLowerCase().includes(q);
  });

  if (!rows.length) return showFieldsEmpty('No fields match your filters.<br /><small>Loosen the search or type chips.</small>');

  elFieldsEmpty.classList.add('hidden');
  elBody.innerHTML = '';

  for (const f of rows) {
    const origin = getOriginInfo(f.modules);
    const table = modelToTable(f.relation);
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="col-field">
        <div class="cell-row">
          <code class="fname">${escHtml(f.name)}</code>
          ${copyBtn(f.name, 'Copy field name')}
          <button class="xref-btn" data-xref="${escHtml(f.name)}" title="Which views touch this field?">↗</button>
        </div>
        ${f.string ? `<div class="flabel">${escHtml(f.string)}</div>` : ''}
      </td>
      <td class="col-type">${typeBadge(f.type)}</td>
      <td class="col-comodel">
        <div class="cell-row">
          <code>${escHtml(f.relation || '')}</code>
          ${f.relation ? copyBtn(f.relation, 'Copy model name') : ''}
        </div>
        ${table ? `<div class="tsub" title="PostgreSQL table">⛁ ${escHtml(table)}${copyBtn(table, 'Copy table name')}</div>` : ''}
      </td>
      <td class="col-widget">${widgetHtml(f.name)}</td>
      <td class="col-extra">${extraHtml(f)}</td>
      <td class="col-origin">
        <span class="badge ${origin.cls}" title="${escHtml(originTitle(f.modules))}">${escHtml(origin.label)}</span>
      </td>`;
    elBody.appendChild(tr);
  }

  const custom = rows.filter((f) => getOriginInfo(f.modules).isCustom).length;
  elCount.textContent = `${rows.length} field${rows.length !== 1 ? 's' : ''}`;
  if (!originsVerified()) {
    elOriginSplit.textContent = `${rows.length - custom} known core · ${custom} unverified`;
    elOriginSplit.title = 'ir.module.module is not readable for this user, so module '
      + 'origins fall back to a static list of core modules. Needs Settings › Technical.';
  } else {
    elOriginSplit.textContent = custom
      ? `${rows.length - custom} core · ${custom} custom/OCA`
      : `${rows.length} core`;
    elOriginSplit.title = '';
  }

  elStatsBar.classList.remove('hidden');
  elTableWrap.classList.remove('hidden');
}

/**
 * Empty / error state for ONE pane.
 *
 * ⚠️ Up to 2.8.0 every caller went through showFieldsEmpty(), including
 * ensureTabLoaded()'s "this origin is not an Odoo server" branch — which runs
 * for whichever tab is open. On Access, Views, Triggers or Map the explanation
 * was therefore written into the HIDDEN Fields pane and the user was left
 * staring at a blank tab with no reason given.
 */
const PANE_EMPTY = {
  fields:   () => ({ box: elFieldsEmpty, msg: elFieldsMsg,  wraps: [elTableWrap, elStatsBar] }),
  map:      () => ({ box: elMapEmpty,    msg: elMapMsg,     wraps: [elMapWrap] }),
  views:    () => ({ box: elViewsEmpty,  msg: elViewsMsg,   wraps: [elViewsList, elViewsStats] }),
  access:   () => ({ box: elAccessEmpty, msg: elAccessMsg,  wraps: [elAccessWrap, elAccessEff] }),
  triggers: () => ({ box: elTrigEmpty,   msg: elTrigMsg,    wraps: [elTrigWrap] }),
  trace:    () => ({ box: elTraceEmpty,  msg: elTraceMsg,   wraps: [elTraceWrap, elTraceStats] }),
  rpc:      () => ({ box: elRpcEmpty,    msg: $('rpc-empty-msg'), wraps: [elRpcWrap, elRpcStats] }),
};

function showPaneEmpty(tab, html) {
  const pane = (PANE_EMPTY[tab] || PANE_EMPTY.fields)();
  if (!pane.box || !pane.msg) return;
  pane.wraps.forEach((w) => w && w.classList.add('hidden'));
  pane.msg.innerHTML = html;
  pane.box.classList.remove('hidden');
}

function showFieldsEmpty(msg) {
  showPaneEmpty('fields', msg);
}

// fields_get() only returns keys backed by Field.get_description(); relation_table /
// column1 / column2 / relation_field / modules exist ONLY as ir.model.fields columns
// (verified in odoo/fields.py 14.0→18.0). ir.model.fields lost perm_read for
// base.group_user in v15, so this can legitimately 403 — degrade, never throw.
async function fetchFieldExtras(model) {
  try {
    const rows = await searchRead('ir.model.fields', [['model', '=', model]],
      ['name', 'relation_field', 'relation_table', 'column1', 'column2', 'modules']);
    extrasAvailable = true;
    return Object.fromEntries(rows.map((r) => [r.name, {
      relation_field: r.relation_field || null,
      relation_table: r.relation_table || null,
      column1: r.column1 || null,
      column2: r.column2 || null,
      modules: r.modules || null,
    }]));
  } catch {
    extrasAvailable = false;
    return {};
  }
}

// ── Form widgets ────────────────────────────────────────────────────────────
// Which JS component renders each field. The COMBINED arch (post-inheritance) is
// what the client actually renders, and get_views/fields_view_get already return
// it — so this is the widget the user is looking at, not the one some base view
// declared before three modules patched it.
let archWidgets = null;        // Map<field_name, string[]> | null (not fetched / unavailable)
let archWidgetsModel = null;   // model the map belongs to
let archWidgetsType = null;    // view type the map was read from (form/list/kanban/…)

/**
 * Combined arch of `viewType` for the current model.
 *
 * ⚠️ Up to 2.8.0 this was hardcoded to 'form', while the Views tab had already
 * been made view-type aware. Open a list or a kanban and every single row read
 * "not on form" — technically true, useless in practice. The type now comes
 * from the page DOM (activeViewType), same source the Views tab uses.
 *
 * ctx.viewId is only ever a FORM view id (that is all rpc_interceptor tracks),
 * so it is passed only when the type actually is form; for anything else the
 * server resolves its own default.
 */
async function fetchArch(viewType = 'form') {
  const vid = viewType === 'form' ? (ctx.viewId || false) : false;
  try {                                     // v16+
    const r = await callKw(ctx.model, 'get_views', [[[vid, viewType]]], { options: {} });
    const v = r?.views?.[viewType];
    if (v?.arch) return v.arch;
  } catch { /* fall through */ }
  try {                                     // v14–v16
    const kw = { view_type: viewType };
    if (vid) kw.view_id = vid;
    const r = await callKw(ctx.model, 'fields_view_get', [], kw);
    if (r?.arch) return r.arch;
  } catch { /* ignore */ }
  return null;
}

/** true when el sits inside an inline subview (<field><list>…<field/></list></field>). */
function insideField(el) {
  for (let p = el.parentNode; p && p.nodeType === 1; p = p.parentNode) {
    if (p.tagName === 'field') return true;
  }
  return false;
}

/** field name → widgets used on it, from the combined arch. */
function widgetsFromArch(arch) {
  const map = new Map();
  let doc;
  try { doc = new DOMParser().parseFromString(arch, 'text/xml'); } catch { return map; }
  if (!doc || doc.getElementsByTagName('parsererror').length) return map;

  for (const el of doc.getElementsByTagName('field')) {
    const name = el.getAttribute('name');
    if (!name) continue;
    // Skip fields belonging to an embedded subview — those are the COMODEL's
    // fields and would collide with same-named fields on this model.
    if (insideField(el)) continue;
    if (!map.has(name)) map.set(name, []);
    const w = el.getAttribute('widget');
    if (w && !map.get(name).includes(w)) map.get(name).push(w);
  }
  return map;
}

/** Populate archWidgets for the current model + the view type on screen.
 *  Never throws — the column just degrades to "—" if the view can't be read. */
async function ensureArchWidgets() {
  const viewType = await currentViewType();
  widgetsStale = false;                     // whatever we do below uses the live type
  if (archWidgets && archWidgetsModel === ctx.model && archWidgetsType === viewType) {
    return archWidgets;
  }
  archWidgetsModel = ctx.model;
  archWidgetsType = viewType;
  // A view switch (or a model change) can land while the arch is in flight.
  // Both assignments below are therefore conditional: an older call must never
  // overwrite the state a newer one already claimed.
  const stillOurs = () => archWidgetsModel === ctx.model && archWidgetsType === viewType;
  try {
    const arch = await fetchArch(viewType);
    if (!stillOurs()) return archWidgets;
    archWidgets = arch ? widgetsFromArch(arch) : null;
  } catch {
    if (stillOurs()) archWidgets = null;
  }
  return archWidgets;
}

/** Cell content for the Widget column. */
function widgetHtml(fieldName) {
  const vt = archWidgetsType || 'form';
  if (!archWidgets) return `<span class="wdg-na" title="${escHtml(vt)} view not readable">—</span>`;
  const w = archWidgets.get(fieldName);
  if (!w) {
    return `<span class="wdg-absent" title="this field is not on the rendered ${escHtml(vt)} view">not on ${escHtml(vt)}</span>`;
  }
  if (!w.length) {
    return '<span class="wdg-default" title="no widget= attribute — rendered by the default component for this field type">default</span>';
  }
  return w.map((x) =>
    `<span class="wdg" title="widget=&quot;${escHtml(x)}&quot;">${escHtml(x)}</span>`).join('');
}

/** Populate allFields (relational fields + ir.model.fields extras) once. */
async function ensureFields() {
  if (allFields.length) return;
  const [raw, extras] = await Promise.all([
    callKw(ctx.model, 'fields_get', [], {
      attributes: ['string', 'type', 'relation', 'required', 'readonly', 'store', 'domain', 'help'],
    }),
    fetchFieldExtras(ctx.model),
  ]);
  await loadModuleKinds();
  await ensureArchWidgets();

  const REL = new Set(['many2one', 'one2many', 'many2many']);
  const ORDER = { many2one: 0, one2many: 1, many2many: 2 };

  allFields = Object.entries(raw)
    .filter(([, m]) => REL.has(m.type))
    .map(([name, m]) => ({ name, ...m, ...(extras[name] || {}) }))
    .sort((a, b) => (ORDER[a.type] - ORDER[b.type]) || a.name.localeCompare(b.name));
}

async function loadFields() {
  hideAlert();
  setLoading(true, 'Fetching fields…');
  elTableWrap.classList.add('hidden');
  elStatsBar.classList.add('hidden');
  elFieldsEmpty.classList.add('hidden');

  try {
    await ensureFields();
    renderFields();
    btnExport.disabled = false;

    if (!extrasAvailable && !extrasWarned) {
      extrasWarned = true;
      showAlert('Origin badges & exact M2M tables need Settings › Technical access.', 'info');
    }
  } catch (err) {
    showFieldsEmpty(`⚠️ ${escHtml(err.message)}<br /><small>Log in to Odoo and open a form view.</small>`);
  } finally {
    setLoading(false);
  }
}

function exportCSV() {
  const q = searchInput.value.trim().toLowerCase();
  const rows = allFields.filter((f) => activeTypes.has(f.type)
    && (!q || `${f.name} ${f.string || ''} ${f.relation || ''}`.toLowerCase().includes(q)));

  const vt = archWidgetsType || 'form';
  const head = ['field_name', 'label', 'type', 'comodel', 'db_table', 'relation_table',
    'column1', 'column2', 'm2m_names_source', 'relation_field',
    'widget', 'view_type', 'on_view',
    'required', 'readonly', 'store', 'modules'];
  const body = rows.map((f) => {
    const w = archWidgets ? archWidgets.get(f.name) : undefined;
    // Fall back to the naming convention when ir.model.fields was unreadable,
    // but SAY SO in its own column — a guessed table silently mixed in with
    // read ones is worse than no value at all.
    const g = f.type === 'many2many' ? m2mGuess(ctx.model, f.relation) : null;
    const exact = !!(f.relation_table || (f.column1 && f.column2));
    const src = f.type !== 'many2many' ? '' : exact ? 'ir.model.fields' : (g ? 'convention' : 'unknown');
    return [
      f.name, f.string || '', f.type, f.relation || '', modelToTable(f.relation),
      f.relation_table || (g ? g.table : ''),
      f.column1 || (g ? g.column1 : ''), f.column2 || (g ? g.column2 : ''),
      src, f.relation_field || '',
      w && w.length ? w.join(' ') : '', vt, w ? 1 : 0,
      f.required ? 1 : 0, f.readonly ? 1 : 0, f.store ? 1 : 0, f.modules || '',
    ];
  });

  const csv = [head, ...body]
    .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))
    .join('\r\n');

  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  Object.assign(document.createElement('a'), {
    href: url, download: `${ctx.model || 'odoo'}_relational_fields.csv`,
  }).click();
  // Revoking synchronously races the download in some Chrome builds.
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

// ══ TAB: VIEWS ══════════════════════════════════════════════════════════════
const VIEW_FIELDS_BASE = ['name', 'model', 'type', 'mode', 'priority', 'active', 'inherit_id', 'arch'];

/** v19 renamed ir.ui.view.groups_id → group_ids (many2many _ids convention).
 *  Resolve the actual name once via fields_get; cache. null → neither exists. */
let viewGroupsField;   // undefined = unresolved, then 'group_ids' | 'groups_id' | null
async function resolveViewGroupsField() {
  if (viewGroupsField !== undefined) return viewGroupsField;
  try {
    const fg = await callKw('ir.ui.view', 'fields_get', [['group_ids', 'groups_id']], { attributes: ['type'] });
    viewGroupsField = fg?.group_ids ? 'group_ids' : (fg?.groups_id ? 'groups_id' : null);
  } catch {
    viewGroupsField = 'groups_id';   // legacy default; still degrades if a later read 400s
  }
  return viewGroupsField;
}

/**
 * Resolve the view of `viewType` for ctx.model → {id, err}.
 *
 * Prefer the id captured live from the page's own get_views RPC (form only —
 * that is all the interceptor tracks); else ask the server.
 *
 * ⚠️ 2.8.1 returned a bare null and threw away WHY, so every failure surfaced as
 * "Could not resolve a <type> view for this model. / ir.ui.view read access is
 * required", which was usually the wrong diagnosis. get_views legitimately
 * refuses for reasons unrelated to access: it raises `No default view of type
 * 'kanban' for model X` when the model has no such view (kanban has no default
 * generator, unlike form/list/search), and it returns id = False when Odoo built
 * the arch on the fly instead of reading an ir.ui.view row. So: keep the
 * server's own message, and before giving up ask ir.ui.view the same question
 * Odoo asks itself — (model, type, mode = primary), lowest priority wins
 * (matching rule unchanged 14 → 19, see the "View records" reference).
 */
async function resolveViewId(viewType = 'form') {
  if (viewType === 'form' && ctx.viewId) return { id: ctx.viewId, err: null };

  let err = null;
  try {                                     // v17+
    const r = await callKw(ctx.model, 'get_views', [[[false, viewType]]], { options: {} });
    const v = r?.views?.[viewType];
    if (v?.id) return { id: v.id, err: null };
    if (v) {
      err = `Odoo generated a default ${viewType} view for ${ctx.model} — there is no ir.ui.view record behind it.`;
    }
  } catch (e) { err = e?.message || String(e); }

  try {                                     // v14–v16
    const r = await callKw(ctx.model, 'fields_view_get', [], { view_type: viewType });
    if (r?.view_id) return { id: r.view_id, err: null };
  } catch { /* not this version, or the same failure — keep the first reason */ }

  try {
    const rows = await searchRead('ir.ui.view',
      [['model', '=', ctx.model], ['type', '=', viewType], ['mode', '=', 'primary']],
      ['id'], { order: 'priority,name,id', limit: 1 });
    if (rows?.length) return { id: rows[0].id, err: null };
    if (!err) err = `${ctx.model} has no ${viewType} view.`;
  } catch (e) { if (!err) err = e?.message || String(e); }

  return { id: null, err };
}

/** Direct children of an inheriting arch → what it actually targets. */
function archTargets(arch) {
  if (!arch) return [];
  let doc;
  try { doc = new DOMParser().parseFromString(arch, 'text/xml'); } catch { return []; }
  if (!doc || doc.getElementsByTagName('parsererror').length) return [];
  const root = doc.documentElement;
  if (!root) return [];
  const nodes = root.tagName === 'data' ? [...root.children] : [root];
  return nodes.map((n) => {
    const pos = n.getAttribute('position') || '';
    if (!pos && n.tagName !== 'xpath') return null;      // primary/root arch — not a patch
    if (n.tagName === 'xpath') return { sel: n.getAttribute('expr') || '', pos };
    const attrs = [...n.attributes]
      .filter((a) => a.name !== 'position')
      .map((a) => `${a.name}="${a.value}"`).join(' ');
    return { sel: `<${n.tagName}${attrs ? ' ' + attrs : ''}>`, pos };
  }).filter(Boolean);
}

async function loadViews() {
  // A view switch can land while a load is in flight (the page navigates faster
  // than the RPCs return). Coalesce instead of racing: the second request is
  // remembered and re-run once, so the tab always settles on the type that is
  // actually on screen.
  if (viewsLoading) { viewsReloadPending = true; return; }
  viewsLoading = true;
  hideAlert();
  setLoading(true, 'Resolving view inheritance…');
  elViewsList.classList.add('hidden');
  elViewsStats.classList.add('hidden');
  elViewsEmpty.classList.add('hidden');

  try {
    viewsViewType = await currentViewType();

    const gf = await resolveViewGroupsField();
    const VIEW_FIELDS = gf ? [...VIEW_FIELDS_BASE, gf] : VIEW_FIELDS_BASE;
    const gids = (v) => (gf ? (v[gf] || []) : []);   // normalise → always .groups_id

    let { id: vid, err: vidErr } = await resolveViewId(viewsViewType);

    // Not every model has a view of the type on screen, and the type on screen
    // is not always this model's (embedded views, a stale detection). Dead-
    // ending there was needlessly harsh: fall back to the form view — which
    // every model has — and say what happened instead of showing nothing.
    if (!vid && viewsViewType !== 'form') {
      const alt = await resolveViewId('form');
      if (alt.id) {
        showAlert(`${vidErr || `No ${viewsViewType} view for ${ctx.model}.`} Showing the form view.`, 'info');
        viewsViewType = 'form';
        vid = alt.id;
        vidErr = null;
      }
    }
    if (!vid) throw new Error(vidErr || `Could not resolve a ${viewsViewType} view for this model.`);

    // 1. chain up through inherit_id (primary ancestors, applied root-first)
    const chain = [];
    let cur = (await callKw('ir.ui.view', 'read', [[vid], VIEW_FIELDS]))[0];
    while (cur) {
      chain.unshift(cur);
      const pid = cur.inherit_id ? cur.inherit_id[0] : null;
      cur = pid ? (await callKw('ir.ui.view', 'read', [[pid], VIEW_FIELDS]))[0] : null;
    }

    // 2. descendants. Odoo composes a view from its children with
    //    mode = 'extension' only (view_records reference: "the current view's
    //    children with mode extension are looked up, and their inheritance specs
    //    are applied"). A child with mode = 'primary' is a SEPARATE view that
    //    merely uses this one as its template — its own action opens it.
    //
    //    ⚠️ Up to 2.8.4 those primary children were filtered out in the SQL and
    //    never mentioned, so the tab silently listed fewer views than Odoo's own
    //    "Inherited Views" tab (which shows inherit_children_ids, both modes) and
    //    it looked like rows were missing. They are now fetched and shown, marked
    //    as not applied here — that "why is my inherited view not showing up?"
    //    answer is exactly what this tab exists for. They are NOT descended into:
    //    their extensions apply to them, not to what is on screen.
    //
    //    We descend purely by inherit_id: ir.ui.view.model is NOT required and
    //    inheriting views routinely leave it blank (or set to a mixin model), so a
    //    ['model','=',ctx.model] clause here silently dropped real inherited views.
    const byParent = new Map();
    const seen = new Set(chain.map((v) => v.id));
    let frontier = chain.map((v) => v.id);

    while (frontier.length) {
      const rows = await searchRead('ir.ui.view',
        [['inherit_id', 'in', frontier]],
        VIEW_FIELDS,
        { order: 'priority,id', context: { active_test: false } });
      frontier = [];
      for (const r of rows) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        const pid = r.inherit_id[0];
        if (!byParent.has(pid)) byParent.set(pid, []);
        byParent.get(pid).push(r);
        if (r.mode === 'extension') frontier.push(r.id);   // primary children are leaves here
      }
    }

    // 3. flatten: each primary in the chain, then its extension subtree
    const ordered = [];
    const walk = (id, depth) => {
      for (const child of (byParent.get(id) || [])) {
        // depth 0 is reserved for the resolved chain; a primary child is not part
        // of the composition, so it hangs off its parent like an extension does.
        ordered.push({ ...child, depth, detached: child.mode !== 'extension' });
        walk(child.id, depth + 1);
      }
    };
    for (const p of chain) {
      ordered.push({ ...p, depth: 0, detached: false });
      walk(p.id, 1);
    }

    // 4. owning module + xml_id, from ir.model.data (readable by all users)
    const ids = ordered.map((v) => v.id);
    let imd = {};
    try {
      const rows = await searchRead('ir.model.data',
        [['model', '=', 'ir.ui.view'], ['res_id', 'in', ids]], ['module', 'name', 'res_id']);
      imd = Object.fromEntries(rows.map((r) => [r.res_id, r]));
    } catch { /* no ir.model.data read — module column stays unknown */ }

    await Promise.all([
      loadModuleKinds(),
      loadGroupNames(ordered.flatMap((v) => gids(v))),
    ]);

    viewsData = ordered.map((v) => ({
      ...v,
      groups_id: gids(v),
      module: imd[v.id]?.module || null,
      xmlid: imd[v.id] ? `${imd[v.id].module}.${imd[v.id].name}` : null,
      // A primary child carries inheritance specs too — they are applied to the
      // parent to build ITS arch — so its targets are worth showing. archTargets
      // returns [] for a root arch (no position=/xpath nodes), so this is safe.
      targets: v.inherit_id ? archTargets(v.arch) : [],
      isCurrent: v.id === vid,
    }));

    renderViews();
  } catch (err) {
    viewsData = null;
    elViewsMsg.innerHTML = `⚠️ ${escHtml(err.message)}`
      + `<br /><small>Either this model has no view of that type, or ir.ui.view is not readable for you (Settings › Technical).</small>`;
    elViewsEmpty.classList.remove('hidden');
  } finally {
    viewsLoading = false;
    setLoading(false);
    if (viewsReloadPending) { viewsReloadPending = false; loadViews(); }
  }
}

function renderViews() {
  if (!viewsData) return;
  const q = elViewSearch.value.trim().toLowerCase();
  const showInactive = elShowInactive.checked;

  const matchesQ = (v) => !q
    || `${v.name} ${v.xmlid || ''} ${v.module || ''} ${v.arch || ''}`.toLowerCase().includes(q);

  // Count what the inactive toggle is hiding, so the tab never silently shows
  // fewer views than Odoo's own "Inherited Views" list without saying why.
  const hiddenInactive = showInactive ? 0
    : viewsData.filter((v) => !v.active && matchesQ(v)).length;

  const rows = viewsData.filter((v) => (v.active || showInactive) && matchesQ(v));

  if (!rows.length) {
    elViewsList.classList.add('hidden');
    elViewsStats.classList.add('hidden');
    elViewsMsg.innerHTML = q
      ? `No view in this ${escHtml(viewsViewType)} touches <code>${escHtml(q)}</code>.`
        + (hiddenInactive ? `<br /><small>${hiddenInactive} inactive view(s) match — tick “inactive” to include them.</small>` : '')
      : 'No views found.';
    elViewsEmpty.classList.remove('hidden');
    return;
  }

  elViewsEmpty.classList.add('hidden');
  elViewsList.innerHTML = '';

  let sepDone = false;
  rows.forEach((v, i) => {
    // Divider between the base/current view(s) and everything hanging off them.
    if (!sepDone && v.depth > 0) {
      const sep = document.createElement('div');
      sep.className = 'vseparator';
      sep.innerHTML = '<span>↳ inherited views</span>';
      elViewsList.appendChild(sep);
      sepDone = true;
    }

    const kind = v.module ? kindOf(v.module) : null;
    const modCls = kind === 'custom' ? 'vmod' : kind === 'oca' ? 'vmod' : '';
    const groups = (v.groups_id || []).map((g) => groupNames.get(g) || `#${g}`);

    const targets = (q ? v.targets.filter((t) => `${t.sel} ${t.pos}`.toLowerCase().includes(q)) : v.targets);
    const shown = targets.slice(0, 6);

    // Three roles, not two: the base view of the composition, the extensions
    // that build on it, and primary children — separate views that inherit this
    // one as a template and are NOT applied to what is on screen.
    const isBase = v.depth === 0;
    const isDetached = !!v.detached;
    const roleGlyph = isBase ? '◆' : isDetached ? '⤳' : '↳';
    const roleTitle = isBase ? 'Base view (primary)'
      : isDetached ? 'Primary child — a separate view built from this one, not applied here'
      : 'Inherited view (extension)';

    const div = document.createElement('div');
    div.className = `vrow${v.isCurrent ? ' is-current' : ''}`
      + `${isBase ? ' is-primary' : ' is-ext'}${isDetached ? ' is-detached' : ''}`
      + `${v.active ? '' : ' is-inactive'}${q ? ' is-hit' : ''}`;
    div.style.paddingLeft = `calc(0.6rem + ${v.depth * 0.75}rem)`;
    div.innerHTML = `
      <div class="vrow-head">
        <span class="vseq">${i + 1}.</span>
        <span class="vrole" title="${roleTitle}">${roleGlyph}</span>
        <span class="vname" title="${escHtml(v.name)}">${highlight(escHtml(v.name), q)}</span>
        ${v.isCurrent ? '<span class="vtag vtag-current" title="The view actually rendered on this page">★ current</span>' : ''}
        ${copyBtn(v.xmlid || String(v.id), 'Copy external ID')}
      </div>
      <div class="vxml">
        ${v.xmlid
          ? `<span class="${modCls}">${escHtml(v.module)}</span>.${escHtml(v.xmlid.slice(v.module.length + 1))}`
          : `<span class="vmod">no external ID</span>`} <span style="opacity:.6">· id ${v.id}</span>
      </div>
      <div class="vmeta">
        ${isBase
          ? '<span class="vtag vtag-primary">base view</span>'
          : isDetached
            ? '<span class="vtag vtag-detached" title="mode=primary: Odoo builds a separate view from this one and does NOT apply it to the view on screen. Its own action opens it.">primary · not applied here</span>'
            : '<span class="vtag vtag-ext">inherited</span>'}
        <span class="vtag">prio ${v.priority}</span>
        ${!v.active ? '<span class="vtag vtag-off">active=False</span>' : ''}
        ${groups.length ? `<span class="vtag vtag-groups" title="applies only to these groups">🔒 ${escHtml(groups.join(', '))}</span>` : ''}
        ${kind && kind !== 'core' ? `<span class="badge badge-${kind}">${escHtml(kind)}</span>` : ''}
      </div>
      ${shown.length ? `<div class="vtargets">${shown.map((t) => `
        <div class="vtarget">${highlight(escHtml(t.sel), q)} ${t.pos ? `<span class="vpos">position=${escHtml(t.pos)}</span>` : ''}</div>`).join('')}
        ${targets.length > shown.length ? `<div class="vmore">+${targets.length - shown.length} more…</div>` : ''}
      </div>` : ''}`;
    elViewsList.appendChild(div);
  });

  const applied = rows.filter((v) => !v.detached).length;
  const detached = rows.length - applied;
  elViewsCount.textContent =
    `${applied} view${applied !== 1 ? 's' : ''} compose this ${viewsViewType} view`
    + (detached ? ` · ${detached} primary (not applied)` : '')
    + (hiddenInactive ? ` · ${hiddenInactive} inactive hidden` : '');
  elViewsStats.classList.remove('hidden');
  elViewsList.classList.remove('hidden');
}

// ══ TAB: ACCESS ═════════════════════════════════════════════════════════════
async function loadGroupNames(ids) {
  const missing = [...new Set(ids)].filter((i) => !groupNames.has(i));
  if (!missing.length) return;
  try {
    const rows = await callKw('res.groups', 'read', [missing, ['display_name']]);
    for (const r of rows) groupNames.set(r.id, r.display_name);
  } catch { /* keep #id fallback */ }
}

/**
 * v19 renamed the res.groups m2m links across the ir.* family to the _ids
 * convention (ir.ui.view.groups_id → group_ids, and the same on
 * ir.actions.act_window / ir.actions.server / ir.ui.menu — verified on the 19.0
 * branch). ir.rule's link is historically named `groups`, not `groups_id`, so it
 * is a separate question, and this code deliberately does not assume an answer:
 * it asks fields_get which name this server actually has. Same defence as
 * resolveViewGroupsField() — the Access tab was the one tab that skipped it.
 */
let ruleGroupsField;   // undefined = unresolved, then 'group_ids' | 'groups' | null
async function resolveRuleGroupsField() {
  if (ruleGroupsField !== undefined) return ruleGroupsField;
  try {
    const fg = await callKw('ir.rule', 'fields_get', [['group_ids', 'groups']], { attributes: ['type'] });
    ruleGroupsField = fg?.group_ids ? 'group_ids' : (fg?.groups ? 'groups' : null);
  } catch {
    ruleGroupsField = 'groups';   // legacy default; safeSearchRead still degrades
  }
  return ruleGroupsField;
}

/** Same question for ir.model.access, whose link is a m2o (`group_id`). */
let aclGroupField;     // undefined = unresolved, then 'group_id' | null
async function resolveAclGroupField() {
  if (aclGroupField !== undefined) return aclGroupField;
  try {
    const fg = await callKw('ir.model.access', 'fields_get', [['group_id', 'group_ids']], { attributes: ['type'] });
    aclGroupField = fg?.group_id ? 'group_id' : (fg?.group_ids ? 'group_ids' : null);
  } catch {
    aclGroupField = 'group_id';
  }
  return aclGroupField;
}

/** Current user's group ids. v19 renamed res.users.groups_id → group_ids. */
async function loadMyGroups(uid) {
  for (const f of ['groups_id', 'group_ids']) {
    try {
      const r = await callKw('res.users', 'read', [[uid], [f]]);
      const ids = r?.[0]?.[f];
      if (Array.isArray(ids)) return new Set(ids);
    } catch { /* try next name */ }
  }
  return new Set();
}

/** Effective CRUD for the current user on the model.
 *  v18+: has_access(op) (multi → args = [ids, op]).
 *  v14–17: check_access_rights(op, raise_exception=False) (@api.model → args = [op]).
 *
 *  SCOPE: both are called on an EMPTY recordset, so only the ir.model.access
 *  layer is evaluated — record rules never run against a specific row. This
 *  answers "can I write to this model at all", not "can I write to THIS record".
 *  The UI is labelled accordingly; the ir.rule list below it is the other half. */
async function effectiveAccess(model) {
  const ops = ['read', 'write', 'create', 'unlink'];
  const probe = async (op) => {
    try {
      return await callKw(model, 'has_access', [[], op]);
    } catch {
      try {
        return await callKw(model, 'check_access_rights', [op], { raise_exception: false });
      } catch {
        return null;                       // unknown — don't lie to the user
      }
    }
  };
  const res = await Promise.all(ops.map(probe));
  return Object.fromEntries(ops.map((o, i) => [o, res[i]]));
}

async function loadAccess() {
  hideAlert();
  setLoading(true, 'Reading ACLs & record rules…');
  elAccessWrap.classList.add('hidden');
  elAccessEff.classList.add('hidden');
  elAccessEmpty.classList.add('hidden');

  try {
    if (!(await ensureOdoo())) throw new Error('Not an Odoo server, or logged out.');
    const uid = session?.uid;
    if (uid) myGroupIds = await loadMyGroups(uid);

    const eff = await effectiveAccess(ctx.model);

    const [rgf, agf] = await Promise.all([resolveRuleGroupsField(), resolveAclGroupField()]);

    const aclWish = ['name', 'perm_read', 'perm_write', 'perm_create', 'perm_unlink', 'active'];
    if (agf) aclWish.push(agf);
    const ruleWish = ['name', 'domain_force', 'perm_read', 'perm_write', 'perm_create', 'perm_unlink', 'active'];
    if (rgf) ruleWish.push(rgf);

    const [aclRes, ruleRes] = await Promise.all([
      trySearchRead('ir.model.access', [['model_id.model', '=', ctx.model]], aclWish,
        { context: { active_test: false } }),
      trySearchRead('ir.rule', [['model_id.model', '=', ctx.model]], ruleWish,
        { context: { active_test: false } }),
    ]);

    // Normalise the version-specific link names to one internal shape, so the
    // renderer never has to know which server it is talking to.
    const acls = aclRes.rows && aclRes.rows.map((a) => ({
      ...a,
      group_id: agf ? a[agf] || false : false,
    }));
    const rules = ruleRes.rows && ruleRes.rows.map((r) => ({
      ...r,
      groups: rgf ? (Array.isArray(r[rgf]) ? r[rgf] : []) : [],
    }));

    if (!acls && !rules) {
      throw new Error(aclRes.err || ruleRes.err || 'ir.model.access / ir.rule are not readable.');
    }

    await loadGroupNames([
      ...(acls || []).map((a) => a.group_id && a.group_id[0]).filter(Boolean),
      ...(rules || []).flatMap((r) => r.groups || []),
    ]);

    // module ownership of each ACL / rule
    let imd = {};
    try {
      const rows = await searchRead('ir.model.data', [
        '|',
        '&', ['model', '=', 'ir.model.access'], ['res_id', 'in', (acls || []).map((a) => a.id)],
        '&', ['model', '=', 'ir.rule'], ['res_id', 'in', (rules || []).map((r) => r.id)],
      ], ['model', 'module', 'name', 'res_id']);
      for (const r of rows) imd[`${r.model}:${r.res_id}`] = r;
    } catch { /* optional */ }

    accessData = { acls, rules, eff, imd, aclErr: aclRes.err, ruleErr: ruleRes.err };
    renderAccess();
  } catch (err) {
    accessData = null;
    const m = err.message || String(err);
    // A 404/403/HTTP failure is the server (or a proxy/WAF) refusing the endpoint,
    // not a permissions problem — don't tell an admin to go grant themselves access.
    const httpBlocked = /\b(404|403|50\d|http|not found)\b/i.test(m);
    const hint = httpBlocked
      ? 'The server returned an HTTP error for these endpoints — a reverse proxy or WAF in front of Odoo may be blocking ir.model.access / ir.rule. This is not a permissions problem.'
      : 'Needs Settings › Technical access.';
    elAccessMsg.innerHTML = `⚠️ ${escHtml(m)}<br /><small>${escHtml(hint)}</small>`;
    elAccessEmpty.classList.remove('hidden');
  } finally {
    setLoading(false);
  }
}

const permChip = (label, val) => {
  const cls = val === null || val === undefined ? 'perm-na' : val ? 'perm-on' : 'perm-off';
  const mark = val === null || val === undefined ? '?' : val ? '✓' : '✗';
  return `<span class="perm ${cls}" title="${label}">${label[0].toUpperCase()} ${mark}</span>`;
};

function renderAccess() {
  if (!accessData) return;
  const { acls, rules, eff, imd, aclErr, ruleErr } = accessData;

  elEffChips.innerHTML = ['read', 'write', 'create', 'unlink'].map((o) => permChip(o, eff[o])).join('');
  elEffUser.textContent = session?.login ? `uid ${session.uid} · ${session.login}` : '';
  elAccessEff.classList.remove('hidden');

  // ── ir.model.access
  elAclList.innerHTML = '';
  if (!acls) {
    elAclList.innerHTML = `<div class="arow"><span class="agroup">${escHtml(aclErr || 'not readable for this user')}</span></div>`;
    elAclCount.textContent = '—';
  } else if (!acls.length) {
    elAclList.innerHTML = '<div class="arow"><span class="agroup">No ACL row → only superuser can touch this model.</span></div>';
    elAclCount.textContent = '0';
  } else {
    const mine = acls.filter((a) => !a.group_id || myGroupIds.has(a.group_id[0])).length;
    elAclCount.textContent = `${acls.length} · ${mine} apply to you`;
    for (const a of acls) {
      const isGlobal = !a.group_id;
      const applies = isGlobal || myGroupIds.has(a.group_id[0]);
      const src = imd[`ir.model.access:${a.id}`];
      const div = document.createElement('div');
      div.className = `arow${applies ? ' is-mine' : ''}${a.active === false ? ' is-inactive' : ''}`;
      div.innerHTML = `
        <div class="arow-head">
          <span class="aname">${escHtml(a.name)}</span>
          <span class="aperms">
            ${permChip('read', a.perm_read)}${permChip('write', a.perm_write)}
            ${permChip('create', a.perm_create)}${permChip('unlink', a.perm_unlink)}
          </span>
        </div>
        <div class="agroup">${isGlobal
          ? '<span class="gglobal">every user (no group)</span>'
          : `<span class="${applies ? 'gmine' : ''}">${escHtml(a.group_id[1])}</span>`}
          ${applies ? ' ← you' : ''}</div>
        ${src ? `<div class="axml"><span class="vmod">${escHtml(src.module)}</span>.${escHtml(src.name)}</div>` : ''}`;
      elAclList.appendChild(div);
    }
  }

  // ── ir.rule
  elRuleList.innerHTML = '';
  if (!rules) {
    elRuleList.innerHTML = `<div class="arow"><span class="agroup">${escHtml(ruleErr || 'not readable for this user')}</span></div>`;
    elRuleCount.textContent = '—';
  } else if (!rules.length) {
    elRuleList.innerHTML = '<div class="arow"><span class="agroup">No record rule — every row of this model is visible.</span></div>';
    elRuleCount.textContent = '0';
  } else {
    const mine = rules.filter((r) => !(r.groups || []).length || (r.groups || []).some((g) => myGroupIds.has(g))).length;
    elRuleCount.textContent = `${rules.length} · ${mine} apply to you`;
    for (const r of rules) {
      const isGlobal = !(r.groups || []).length;
      const applies = isGlobal || (r.groups || []).some((g) => myGroupIds.has(g));
      const src = imd[`ir.rule:${r.id}`];
      const gnames = (r.groups || []).map((g) => groupNames.get(g) || `#${g}`);
      const div = document.createElement('div');
      div.className = `arow${applies ? ' is-mine' : ''}${r.active === false ? ' is-inactive' : ''}`;
      div.innerHTML = `
        <div class="arow-head">
          <span class="aname">${escHtml(r.name)}</span>
          <span class="aperms">
            ${permChip('read', r.perm_read)}${permChip('write', r.perm_write)}
            ${permChip('create', r.perm_create)}${permChip('unlink', r.perm_unlink)}
          </span>
        </div>
        <div class="agroup">${isGlobal
          ? '<span class="gglobal">GLOBAL — ANDed for everyone</span>'
          : `<span class="${applies ? 'gmine' : ''}">${escHtml(gnames.join(', '))}</span>`}
          ${applies ? ' ← you' : ''}${r.active === false ? ' · inactive' : ''}</div>
        <div class="cell-row">
          <div class="adomain">${escHtml(r.domain_force || '[]')}</div>
          ${copyBtn(r.domain_force || '[]', 'Copy domain')}
        </div>
        ${src ? `<div class="axml"><span class="vmod">${escHtml(src.module)}</span>.${escHtml(src.name)}</div>` : ''}`;
      elRuleList.appendChild(div);
    }
  }

  elAccessWrap.classList.remove('hidden');
}

// ══ TAB: MAP (relationship chips) ═══════════════════════════════════════════
const REL_META = {
  many2one:  { label: 'M2O', arrow: '→', cls: 'm2o', dir: 'points to' },
  one2many:  { label: 'O2M', arrow: '↩', cls: 'o2m', dir: 'reverse of' },
  many2many: { label: 'M2M', arrow: '↔', cls: 'm2m', dir: 'links to' },
};

async function loadMap() {
  hideAlert();
  setLoading(true, 'Mapping relations…');
  elMapWrap.classList.add('hidden');
  elMapEmpty.classList.add('hidden');
  try {
    await ensureFields();
    renderMap();
  } catch (err) {
    mapRendered = false;
    elMapMsg.innerHTML = `⚠️ ${escHtml(err.message)}<br /><small>Log in to Odoo and open a form view.</small>`;
    elMapEmpty.classList.remove('hidden');
  } finally {
    setLoading(false);
  }
}

function renderMap() {
  updateMapBack();
  const rels = allFields.filter((f) => REL_META[f.type]);

  if (!rels.length) {
    elMapWrap.classList.add('hidden');
    elMapMsg.innerHTML = 'No relational fields on this model — nothing to map.';
    elMapEmpty.classList.remove('hidden');
    mapRendered = true;
    return;
  }
  elMapEmpty.classList.add('hidden');

  // dedup target models (valid relations only), first-seen order
  const targets = [];
  const seen = new Set();
  for (const f of rels) {
    const t = f.relation || '';
    if (MODEL_RE.test(t) && !seen.has(t)) { seen.add(t); targets.push(t); }
  }

  const srcRows = rels.map((f) => {
    const m = REL_META[f.type];
    const t = f.relation || '';
    const ok = MODEL_RE.test(t);
    return `
      <div class="erd-row ${m.cls}" data-target="${ok ? escHtml(t) : ''}">
        <span class="erd-key">${m.label}</span>
        <span class="erd-fname">${escHtml(f.name)}</span>
        <span class="erd-fmodel">${escHtml(t || '—')}</span>
        <span class="erd-port erd-port-r"></span>
      </div>`;
  }).join('');

  const tgtBoxes = targets.map((t) => `
    <button class="erd-tbox" data-model="${escHtml(t)}" data-tname="${escHtml(t)}" title="Inspect ${escHtml(t)}">
      <span class="erd-port erd-port-l"></span>
      <span class="erd-tbox-head"><span class="erd-tname">${escHtml(t)}</span></span>
      <span class="erd-tbox-col"><span class="erd-pk">PK</span> id</span>
      <span class="erd-dbtable">⛁ ${escHtml(modelToTable(t))}</span>
    </button>`).join('');

  elMapWrap.innerHTML = `
    <div class="erd-cols" id="erd-cols">
      <svg class="erd-svg" id="erd-svg" xmlns="http://www.w3.org/2000/svg"></svg>
      <div class="erd-col-left">
        <div class="erd-table">
          <div class="erd-table-head">
            <span class="erd-tname">${escHtml(ctx.model)}</span>
            <span class="erd-dbtable">⛁ ${escHtml(modelToTable(ctx.model))}</span>
          </div>
          <div class="erd-row erd-row-pk">
            <span class="erd-key erd-key-pk">PK</span>
            <span class="erd-fname">id</span>
            <span class="erd-fmodel">integer</span>
          </div>
          ${srcRows}
        </div>
      </div>
      <div class="erd-col-right">${tgtBoxes}</div>
    </div>`;

  elMapWrap.classList.remove('hidden');
  mapRendered = true;

  const cols = $('erd-cols');
  const svg = $('erd-svg');
  erdRedraw = () => drawErdEdges(cols, svg);
  requestAnimationFrame(() => requestAnimationFrame(erdRedraw));   // after layout settles
  observeErd(cols);
}

/** Draw port→port bezier connectors, colored by cardinality. */
function drawErdEdges(cols, svg) {
  if (!cols || !svg || !document.body.contains(cols)) return;
  const base = cols.getBoundingClientRect();
  const W = cols.offsetWidth;
  const H = cols.offsetHeight;
  if (!W || !H) return;
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

  const ports = {};
  cols.querySelectorAll('.erd-tbox').forEach((b) => { ports[b.dataset.tname] = b.querySelector('.erd-port-l'); });

  let d = '';
  cols.querySelectorAll('.erd-row[data-target]').forEach((row) => {
    const t = row.dataset.target;
    if (!t) return;
    const sp = row.querySelector('.erd-port-r');
    const tp = ports[t];
    if (!sp || !tp) return;
    const s = sp.getBoundingClientRect();
    const e = tp.getBoundingClientRect();
    const sx = s.left + s.width / 2 - base.left, sy = s.top + s.height / 2 - base.top;
    const tx = e.left + e.width / 2 - base.left, ty = e.top + e.height / 2 - base.top;
    const dx = Math.max(28, Math.abs(tx - sx) * 0.45);
    const cls = row.classList.contains('m2o') ? 'm2o' : row.classList.contains('o2m') ? 'o2m' : 'm2m';
    d += `<path class="erd-edge ${cls}" data-target="${escHtml(t)}" fill="none"
            d="M ${sx} ${sy} C ${sx + dx} ${sy}, ${tx - dx} ${ty}, ${tx} ${ty}" />`;
  });
  svg.innerHTML = d;
}

function observeErd(cols) {
  if (_erdObserver) _erdObserver.disconnect();
  if (!cols || typeof ResizeObserver === 'undefined') return;
  _erdObserver = new ResizeObserver(() => { if (erdRedraw) requestAnimationFrame(erdRedraw); });
  _erdObserver.observe(cols);
}

/** Highlight the connector(s) for a hovered field row or target box. */
function highlightErd(target) {
  document.querySelectorAll('.erd-edge').forEach((p) => {
    p.classList.toggle('hot', !!target && p.dataset.target === target);
  });
}

function updateMapBack() { elMapBack.disabled = !modelHistory.length; }

/**
 * PIN — hold the panel on a model the user chose, instead of the one the page
 * is showing.
 *
 * ⚠️ Up to 2.8.0, clicking through the ER map re-pointed ctx… until the next
 * STRONG rpc from the page (a chatter web_read, a form reload, an autosave)
 * fired ODOO_MODEL_UPDATED and threw the panel back to the page's own model,
 * wiping modelHistory on the way. Exploring the graph was interrupted by
 * ambient page activity, which looked like a random bug. Map navigation now
 * pins; going back to the root, or the pin button in the header, releases it.
 */
function setPinned(on) {
  pinnedModel = !!on;
  btnUnpin.classList.toggle('hidden', !pinnedModel);
  elModel.classList.toggle('is-pinned', pinnedModel);
}

/** Re-point the whole panel at a linked model (does NOT navigate the browser). */
function navigateModel(target) {
  if (!MODEL_RE.test(target) || target === ctx.model) return;
  modelHistory.push(ctx.model);
  setPinned(true);
  onModel(target, ctx.origin, null, ctx.tabId);   // stays on the Map tab
}

function mapBack() {
  const prev = modelHistory.pop();
  updateMapBack();
  if (!modelHistory.length) setPinned(false);     // back at the page's own model
  if (prev) onModel(prev, ctx.origin, null, ctx.tabId);
}

/** Release the pin and re-sync with whatever the page is showing now. */
function unpinAndFollowPage() {
  setPinned(false);
  modelHistory = [];
  updateMapBack();
  route();
}

// ══ TAB: TRIGGERS / SIDE-EFFECTS ════════════════════════════════════════════
// Everything that reacts to a record of this model, consolidated from the
// scattered Technical menus. Read-only. Field/link names drift across 14→19, so
// every read goes through safeSearchRead (fields_get-guarded) and degrades
// silently on access denial.
async function loadTriggers() {
  hideAlert();
  setLoading(true, 'Scanning triggers & side-effects…');
  elTrigWrap.classList.add('hidden');
  elTrigEmpty.classList.add('hidden');

  const model = ctx.model;
  try {
    const [auto, srv, cron, con] = await Promise.all([
      safeSearchRead('base.automation', [['model_id.model', '=', model]],
        ['name', 'active', 'trigger', 'filter_domain', 'action_server_id'],
        { context: { active_test: false } }).catch(() => null),
      safeSearchRead('ir.actions.server',
        ['|', ['model_id.model', '=', model], ['binding_model_id.model', '=', model]],
        ['name', 'state', 'usage', 'code', 'model_name', 'binding_model_id']).catch(() => null),
      safeSearchRead('ir.cron', [['model_id.model', '=', model]],
        ['name', 'active', 'interval_number', 'interval_type', 'nextcall'],
        { context: { active_test: false } }).catch(() => null),
      safeSearchRead('ir.model.constraint', [['model.model', '=', model]],
        ['name', 'type', 'definition', 'message']).catch(() => null),
    ]);

    // Hide only backers that already have their own section (crons, automations).
    // Everything else stays — including contextual/cog-menu actions reached via
    // binding_model_id, whose model_id points at another model (usage is
    // ir_actions_server for those). 'contextual' = bound to this model but defined
    // elsewhere; model_name is the stored related model_id.model (may be absent on
    // older servers, in which case we simply don't badge).
    const srvClean = Array.isArray(srv)
      ? srv.filter((a) => a.usage !== 'ir_cron' && a.usage !== 'base_automation')
           .map((a) => ({ ...a, contextual: a.model_name ? a.model_name !== model : false }))
      : srv;

    // External IDs (module.name) so devs can locate each record in code / DB.
    const idOf = (rows) => (Array.isArray(rows) ? rows.map((r) => r.id) : []);
    const pairs = [
      ['base.automation', idOf(auto)],
      ['ir.actions.server', idOf(srvClean)],
      ['ir.cron', idOf(cron)],
      ['ir.model.constraint', idOf(con)],
    ].filter(([, ids]) => ids.length);

    const xref = {};
    if (pairs.length) {
      try {
        const domain = [];
        for (let i = 0; i < pairs.length - 1; i++) domain.push('|');
        for (const [mdl, ids] of pairs) domain.push('&', ['model', '=', mdl], ['res_id', 'in', ids]);
        const rows = await searchRead('ir.model.data', domain, ['model', 'name', 'module', 'res_id']);
        for (const r of rows) xref[`${r.model}:${r.res_id}`] = `${r.module}.${r.name}`;
      } catch { /* external IDs optional */ }
    }

    triggersData = { auto, srv: srvClean, cron, con, xref };
    renderTriggers();
  } catch (err) {
    triggersData = null;
    elTrigMsg.innerHTML = `⚠️ ${escHtml(err.message)}<br /><small>Most of this needs Settings › Technical access.</small>`;
    elTrigEmpty.classList.remove('hidden');
  } finally {
    setLoading(false);
  }
}

const trigBadge = (txt, cls = '') => `<span class="trig-badge ${cls}">${escHtml(txt)}</span>`;
const codePreview = (code, n = 6) => {
  const lines = String(code || '').replace(/\r/g, '').split('\n').filter((l) => l.trim());
  return lines.slice(0, n).join('\n') + (lines.length > n ? `\n… +${lines.length - n} more lines` : '');
};

/** external-ID line: "module.name · id N" + copy, so the record is findable. */
function xrefLine(model, id, xref) {
  const xid = xref[`${model}:${id}`];
  const dot = xid ? xid.indexOf('.') : -1;
  return `<div class="axml">${
    dot > 0
      ? `<span class="vmod">${escHtml(xid.slice(0, dot))}</span>.${escHtml(xid.slice(dot + 1))} <span style="opacity:.6">· id ${id}</span>`
      : `<span style="opacity:.6">id ${id} · no external ID</span>`
  } ${copyBtn(xid || String(id), 'Copy external ID')}</div>`;
}

function trigSection(title, sub, rows, renderRow) {
  const wrap = document.createElement('div');
  const count = rows === null ? '—' : String(rows.length);
  let body;
  if (rows === null) body = '<div class="arow"><span class="agroup">not readable for this user</span></div>';
  else if (!rows.length) body = '<div class="arow"><span class="agroup">none</span></div>';
  else body = rows.map(renderRow).join('');
  wrap.innerHTML = `
    <h2 class="sec-title">
      <span>${escHtml(title)} <span class="sec-sub">— ${escHtml(sub)}</span></span>
      <span class="sec-count">${count}</span>
    </h2>
    <div>${body}</div>`;
  return wrap;
}

function renderTriggers() {
  if (!triggersData) return;
  const { auto, srv, cron, con, xref } = triggersData;

  const total = [auto, srv, cron, con].reduce((n, a) => n + (Array.isArray(a) ? a.length : 0), 0);
  const allNull = [auto, srv, cron, con].every((a) => a === null);

  if (allNull) {
    elTrigWrap.classList.add('hidden');
    elTrigMsg.innerHTML = 'None of the trigger tables are readable for this user.<br /><small>Needs Settings › Technical access.</small>';
    elTrigEmpty.classList.remove('hidden');
    return;
  }
  if (total === 0) {
    elTrigWrap.classList.add('hidden');
    elTrigMsg.innerHTML = `Nothing fires on <code>${escHtml(ctx.model)}</code>.<br /><small>No automations, server actions, crons or SQL constraints target it.</small>`;
    elTrigEmpty.classList.remove('hidden');
    return;
  }

  elTrigEmpty.classList.add('hidden');
  elTrigWrap.innerHTML = '';

  elTrigWrap.appendChild(trigSection('base.automation', 'automated actions', auto, (a) => {
    const dom = a.filter_domain && a.filter_domain !== '[]' && a.filter_domain !== 'False';
    const act = Array.isArray(a.action_server_id) ? a.action_server_id[1] : null;
    return `
      <div class="arow${a.active === false ? ' is-inactive' : ''}">
        <div class="arow-head">
          <span class="aname">${escHtml(a.name)}</span>
          ${trigBadge(a.trigger || '?', 'tb-trigger')}
          ${a.active === false ? trigBadge('inactive', 'tb-off') : ''}
        </div>
        ${act ? `<div class="agroup">→ server action: ${escHtml(act)}</div>` : ''}
        ${dom ? `<div class="adomain">${escHtml(a.filter_domain)}</div>` : ''}
        ${xrefLine('base.automation', a.id, xref)}
      </div>`;
  }));

  elTrigWrap.appendChild(trigSection('ir.actions.server', 'server actions + contextual (cog-menu) actions', srv, (a) => {
    const isCode = a.state === 'code' || (!a.state && a.code);
    return `
      <div class="arow">
        <div class="arow-head">
          <span class="aname">${escHtml(a.name)}</span>
          ${trigBadge(a.state || 'action', 'tb-state')}
          ${a.contextual ? trigBadge('contextual', 'tb-trigger') : ''}
        </div>
        ${isCode && a.code ? `<div class="adomain">${escHtml(codePreview(a.code))}</div>` : ''}
        ${xrefLine('ir.actions.server', a.id, xref)}
      </div>`;
  }));

  elTrigWrap.appendChild(trigSection('ir.cron', 'scheduled actions', cron, (c) => {
    const every = c.interval_number != null ? `every ${c.interval_number} ${escHtml(c.interval_type || '')}` : '';
    const next = c.nextcall ? ` · next ${escHtml(c.nextcall)}` : '';
    return `
      <div class="arow${c.active === false ? ' is-inactive' : ''}">
        <div class="arow-head">
          <span class="aname">${escHtml(c.name)}</span>
          ${trigBadge(c.active === false ? 'inactive' : 'active', c.active === false ? 'tb-off' : 'tb-on')}
        </div>
        ${every ? `<div class="agroup">${every}${next}</div>` : ''}
        ${xrefLine('ir.cron', c.id, xref)}
      </div>`;
  }));

  const conLabel = (t) => ({ u: 'UNIQUE / CHECK', f: 'FOREIGN KEY' }[t] || (t || 'constraint'));
  elTrigWrap.appendChild(trigSection('ir.model.constraint', 'SQL constraints — reject invalid writes', con, (k) => `
      <div class="arow">
        <div class="arow-head">
          <span class="aname">${escHtml(k.name)}</span>
          ${trigBadge(conLabel(k.type), 'tb-con')}
        </div>
        ${k.definition ? `<div class="adomain">${escHtml(k.definition)}</div>` : ''}
        ${k.message ? `<div class="agroup">⚠ ${escHtml(k.message)}</div>` : ''}
        ${xrefLine('ir.model.constraint', k.id, xref)}
      </div>`));

  elTrigWrap.classList.remove('hidden');
}

// ══ TAB: RPC MONITOR ════════════════════════════════════════════════════════
// Live, ORM-aware view of the call_kw traffic the page makes: model.method,
// duration, record count, status — with N+1 detection. Fed by rpc_interceptor
// (MAIN world) → content_script → here. Metadata only; nothing is persisted.
function ingestRpc(msg, sender) {
  if (!rpcRecording) return;
  // Same-tab only. A second window on the SAME origin (two prod tabs) would
  // otherwise bleed its calls — and its N+1 counts — into this panel's monitor.
  // ODOO_MODEL_UPDATED already guards this way; the RPC feed did not. tabId comes
  // from Chrome (sender.tab), not the page, so it cannot be spoofed.
  const tabId = sender?.tab?.id;
  if (tabCtx.tabId != null && tabId != null && tabId !== tabCtx.tabId) return;
  if (msg.origin !== ctx.origin) return;
  if (typeof msg.method !== 'string' || !MODEL_RE.test(msg.model || '')) return;
  rpcLog.push({
    ts: Date.now(),
    model: msg.model,
    method: msg.method,
    dur: Number.isFinite(msg.dur) ? msg.dur : null,
    recs: Number.isInteger(msg.recs) ? msg.recs : null,
    status: msg.status === 'error' ? 'error' : 'ok',
    kind: msg.kind === 'button' ? 'button' : 'rpc',
  });
  if (rpcLog.length > RPC_MAX) rpcLog.splice(0, rpcLog.length - RPC_MAX);
  if (activeTab === 'rpc') queueRpcRender();
}

function queueRpcRender() {
  if (_rpcRenderQueued) return;
  _rpcRenderQueued = true;
  requestAnimationFrame(() => { _rpcRenderQueued = false; renderRpc(); });
}

const durClass = (d) => (d == null ? '' : d >= 300 ? 'd-hi' : d >= 80 ? 'd-mid' : 'd-lo');

function renderRpc() {
  elRpcRecord.textContent = rpcRecording ? '⏸ recording' : '▶ paused';
  elRpcRecord.classList.toggle('is-rec', rpcRecording);

  if (!rpcLog.length) {
    elRpcWrap.classList.add('hidden');
    elRpcStats.classList.add('hidden');
    elRpcEmpty.classList.remove('hidden');
    return;
  }
  elRpcEmpty.classList.add('hidden');

  const q = elRpcSearch.value.trim().toLowerCase();
  const rows = rpcLog.filter((r) => !q || `${r.model} ${r.method}`.toLowerCase().includes(q));

  const counts = new Map();
  for (const r of rows) {
    const k = `${r.model}.${r.method}`;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const hot = [...counts.entries()].filter(([, n]) => n >= 5).sort((a, b) => b[1] - a[1]).slice(0, 3);

  elRpcCount.textContent = `${rows.length} call${rows.length !== 1 ? 's' : ''}${rpcLog.length >= RPC_MAX ? ' (capped)' : ''}`;
  elRpcHot.innerHTML = hot.length
    ? `⚠ N+1? ${hot.map(([k, n]) => `<code>${escHtml(k)}</code> ×${n}`).join(' · ')}`
    : '';
  elRpcStats.classList.remove('hidden');

  const view = rows.slice(-200).reverse();
  elRpcWrap.innerHTML = view.map((r) => {
    const t = new Date(r.ts).toLocaleTimeString([], { hour12: false });
    const dur = r.dur == null ? '' : `${r.dur} ms`;
    const recs = r.recs == null ? '' : `${r.recs}`;
    const nplus = (counts.get(`${r.model}.${r.method}`) || 0) >= 5;
    return `
      <div class="rpc-row${r.status === 'error' ? ' is-err' : ''}">
        <span class="rpc-time">${t}</span>
        <span class="rpc-method">${r.kind === 'button' ? '<span class="rpc-btn" title="call_button — triggered by a button in the UI">BTN</span>' : ''}${escHtml(r.method)}${nplus ? '<span class="rpc-nplus" title="fired repeatedly — possible N+1">N+</span>' : ''}</span>
        <code class="rpc-model">${escHtml(r.model)}</code>
        <span class="rpc-dur ${durClass(r.dur)}">${dur}</span>
        <span class="rpc-recs" title="records returned">${recs}</span>
      </div>`;
  }).join('');
  elRpcWrap.classList.remove('hidden');
}

/**
 * Pause used to be panel-side only: the page kept intercepting, cloning and
 * parsing every response while the user thought recording had stopped. Push the
 * flag down so "paused" actually means zero overhead on the page.
 */
function pushRpcControl() {
  const tabId = ctx.tabId || tabCtx.tabId;
  if (!tabId) return;
  chrome.tabs.sendMessage(tabId, { type: 'ODOO_RPC_CONTROL', recording: rpcRecording })
    .catch(() => { /* page not injected yet — it defaults to recording */ });
}

function toggleRpcRecord() { rpcRecording = !rpcRecording; pushRpcControl(); renderRpc(); }
function clearRpc() { rpcLog = []; renderRpc(); }

// ══ TAB: TRACE (JS module loader) ════════════════════════════════════════════
// Reads Odoo's client module loader (window.odoo.loader) via the MAIN-world
// script — the actual JS load order, dependency graph, and any modules that
// failed or never started. Read-only. The data doesn't require a detected
// model; when one is present it only pins that addon's group to the top at
// render time (see curAddon in renderTrace), never filters.
async function loadTrace() {
  const tabId = ctx.tabId || tabCtx.tabId;
  if (!tabId) { showTraceEmpty('Open the panel from the Odoo tab first (click the toolbar icon there).'); return; }
  elTraceEmpty.classList.add('hidden');
  setLoading(true, 'Reading the JS module loader…');
  try {
    const resp = await chrome.tabs.sendMessage(tabId, { type: 'ODOO_TRACE_COLLECT', origin: ctx.origin });
    traceData = resp && resp.ok ? resp.trace : null;
    if (!traceData || !traceData.ok) {
      showTraceEmpty((traceData && traceData.reason)
        ? escHtml(traceData.reason)
        : ((resp && resp.error) ? escHtml(resp.error) : 'Could not read the module loader.'));
      traceData = null;
      return;
    }
    // Best-effort: pull real module origins (author-based core/OCA/custom) when
    // this is a live Odoo session we can read. On a foreign page or logged out,
    // classification silently falls back to the static CORE_JS_ADDONS list.
    try { if (ctx.origin && await ensureOdoo()) await loadModuleKinds(); } catch { /* offline → static fallback */ }
    renderTrace();
  } catch {
    showTraceEmpty('The page is not reachable — reload the Odoo tab and try again.');
    traceData = null;
  } finally {
    setLoading(false);
  }
}

function showTraceEmpty(html) {
  elTraceStats.classList.add('hidden');
  elTraceWrap.classList.add('hidden');
  elTraceMsg.innerHTML = html;
  elTraceEmpty.classList.remove('hidden');
}

// ── Module → owning addon ─────────────────────────────────────────────────
// The single lever that turns the 2–3k-entry loader dump into "your code vs
// framework". v16+ OWL names are "@addon/path"; legacy AMD names are
// "addon.thing". Either way the first segment is the addon that shipped the JS.
function jsAddon(name) {
  if (!name) return '';
  const n = name[0] === '@' ? name.slice(1) : name;
  return n.split(/[/.]/, 1)[0] || n;
}

// model "sale.order" → likely owning addon "sale". Heuristic only (res.*/ir.*
// map to base, not a same-named addon), so it PINS the group, never filters.
function modelAddon(model) {
  const a = model ? model.split('.')[0] : '';
  return (a === 'res' || a === 'ir') ? '' : a;
}

// Framework addons that flood the loader but aren't in the ~50-name Python
// CORE_MODULES list. Keeps the default "hide core" view working even when
// ir.module.module is unreadable (non-admin). Not exhaustive by design: when a
// live session can read module authors, kindOf() overrides this with the truth.
const CORE_JS_ADDONS = new Set([
  ...CORE_MODULES,
  'http_routing', 'barcodes', 'iap', 'phone_validation', 'google_account',
  'google_gmail', 'google_calendar', 'microsoft_account', 'resource', 'analytic',
  'web_enterprise', 'web_gantt', 'web_grid', 'web_cohort', 'web_map',
  'web_hierarchy', 'web_studio', 'spreadsheet', 'spreadsheet_edition',
  'spreadsheet_dashboard', 'account_edi', 'pos_restaurant', 'website_slides',
  'survey', 'event', 'fleet', 'lunch', 'stock_barcode', 'quality',
]);

// npm-scope pseudo-addons: jsAddon('@odoo/owl') → 'odoo', but there is no
// ir.module.module row named 'odoo', so a live kindOf() would read it as
// 'custom' (get() miss → default) and bury the framework in "app code". Must be
// checked BEFORE kindOf so that confident-but-wrong live result can't win.
// Covers @odoo/owl and @odoo/hoot* (debug/test builds); extend if Odoo ships
// further @odoo/*-scoped packages.
const NON_ADDON_SCOPES = new Set(['odoo']);

// coarse origin of a JS addon: 'core' folds away by default; anything else
// (custom / oca / unknown) is treated as "app code" worth seeing.
function addonKind(addon) {
  if (NON_ADDON_SCOPES.has(addon)) return 'core'; // @odoo/owl, @odoo/hoot*, …
  const k = kindOf(addon);                       // exact when ir.module.module read
  if (k !== 'unknown') return k;                 // core | oca | custom
  return CORE_JS_ADDONS.has(addon) ? 'core' : 'unknown';
}

// A module in `factories` but not in `modules` is only a PROBLEM if it was
// job-queued (jobs → deps unmet, "pending") or its factory threw ("failed").
// Plain never-started modules are lazy (define(...,lazy=true) never calls
// addJob — see module_loader.js) and are perfectly normal, so they are NOT
// issues. The old filter flagged every lazy module; this fixes that.
const isTraceIssue = (m) => !!(m.failed || m.pending);

// ── JS patch detection ──────────────────────────────────────────────────────
// A module that applies patch() imports it from @web/core/utils/patch — a name
// that is stable across v15–19 (verified against Odoo docs). So any module whose
// loader deps include it is a patch. Its OTHER deps are what it patches/imports;
// we drop a few framework utilities a patch commonly pulls in that are never the
// target, and surface the rest as target hints. Best-effort by design: the
// loader records imports, not which object patch() mutated — the full dep list
// is always in the row's expander. On v14–16 the legacy reader only has deps for
// still-pending modules, so patch detection there is partial (documented).
const PATCH_UTIL = '@web/core/utils/patch';
const PATCH_NOISE = new Set([PATCH_UTIL, '@web/core/registry', '@odoo/owl',
  '@web/core/l10n/translation', '@web/core/utils/hooks']);
const isPatchModule = (deps) => Array.isArray(deps) && deps.includes(PATCH_UTIL);
const patchTargetsOf = (deps) => (Array.isArray(deps) ? deps : []).filter((d) => !PATCH_NOISE.has(d));

/** one module row (state glyph, deps/dependents, click-to-expand deps) */
function traceRow(m, q) {
  const state = m.failed ? 'failed'
    : m.pending ? 'pending'
    : m.started ? 'started'
    : 'unstarted';
  const glyph = { started: '◆', failed: '✗', pending: '…', unstarted: '○' }[state];
  const div = document.createElement('div');
  div.className = `trow trow-${state}`;
  div.innerHTML = `
    <div class="trow-head">
      <span class="tseq">${m.order == null ? '–' : m.order + 1}</span>
      <span class="trole" title="${state === 'unstarted' ? 'lazy (loads on demand)' : state}">${glyph}</span>
      <span class="tname" title="${escHtml(m.name)}">${highlight(escHtml(m.name), q)}</span>
      ${copyBtn(m.name, 'Copy module name')}
    </div>
    <div class="tmeta">
      <span class="ttag" title="modules this one imports">deps ${m.deps.length}</span>
      <span class="ttag" title="modules that import this one">used by ${m.dependents}</span>
      ${m.isPatch ? `<span class="ttag ttag-patch" title="applies patch() — imports ${escHtml(PATCH_UTIL)}">patch${m.patchTargets && m.patchTargets.length ? ' → ' + escHtml(m.patchTargets.slice(0, 2).join(', ')) + (m.patchTargets.length > 2 ? ` +${m.patchTargets.length - 2}` : '') : ''}</span>` : ''}
      ${m.failed ? '<span class="ttag ttag-bad">failed</span>' : ''}
      ${m.pending ? '<span class="ttag ttag-warn">stuck (deps unmet)</span>' : ''}
    </div>`;
  if (m.deps.length) {
    const head = div.querySelector('.trow-head');
    head.style.cursor = 'pointer';
    head.title = 'Show dependencies';
    head.addEventListener('click', (e) => {
      if (e.target.closest('.copy-btn')) return;
      let d = div.querySelector('.tdeps');
      if (d) { d.remove(); return; }
      d = document.createElement('div');
      d.className = 'tdeps';
      d.innerHTML = m.deps.map((x) => `<code>${escHtml(x)}</code>`).join('');
      div.appendChild(d);
    });
  }
  return div;
}

function renderTrace() {
  if (!traceData || !traceData.ok) return;
  const q = (elTraceSearch.value || '').trim().toLowerCase();
  const issuesOnly = !!(elTraceIssues && elTraceIssues.checked);
  const showCore   = !!(elTraceShowCore && elTraceShowCore.checked);
  const patchesOnly = !!(elTracePatches && elTracePatches.checked);
  const customPatchesOnly = !!(elTraceCustomPatches && elTraceCustomPatches.checked);
  const s = traceData.stats || {};
  const curAddon = modelAddon(ctx.model);

  // classify every module once
  const mods = traceData.modules.map((m) => ({
    ...m,
    addon: jsAddon(m.name),
    kind: addonKind(jsAddon(m.name)),
    issue: isTraceIssue(m),
    isPatch: isPatchModule(m.deps),
    patchTargets: patchTargetsOf(m.deps),
  }));

  const matchesQ = (m) => !q || m.name.toLowerCase().includes(q);

  /**
   * Is this core module folded away right now?
   *
   * ⚠️ Up to 2.8.1 the three toggles were evaluated with early returns, so they
   * did not compose. "patches" hard-coded `kind !== 'core'` and then
   * `return true`, which made "core" a no-op beside it: ticking core added
   * nothing to the list, and unticking it removed nothing. "issues only"
   * returned before the fold for the same reason. Now there is ONE predicate:
   * the restrictive toggles (issues / patches) narrow the set, and "core" then
   * applies inside whatever they left.
   *
   * Exceptions kept from 2.8.1: never fold a FAILURE (a core module that broke
   * is the thing you opened Trace for), and never fold the addon that owns the
   * inspected model — on Enterprise that addon is often core itself (sale, …).
   * The "never fold a patch" exception now applies only to the UNFILTERED list:
   * once the user filters TO patches every row is a patch, so "core" has to be
   * what decides whether the framework's own patches appear.
   */
  const isCurrentAddon = (m) => !!curAddon && m.addon === curAddon;
  const coreFolded = (m) =>
    !showCore
    && m.kind === 'core'
    && !m.issue
    && !isCurrentAddon(m)
    && !(m.isPatch && !patchesOnly);

  let coreHidden = 0;
  const visible = mods.filter((m) => {
    if (!matchesQ(m)) return false;
    if (issuesOnly && !m.issue) return false;      // AND: issues + patches → patches that broke
    if (patchesOnly && !m.isPatch) return false;
    // "custom patches" — patches owned by a non-core (custom / OCA / unknown)
    // module: your own overrides of Odoo core JS. A one-click narrowing that ANDs
    // with the rest and holds regardless of the core/patches toggles. Non-core
    // rows never reach coreFolded (that needs kind==='core'), so nothing here is
    // silently folded and the "core hidden" line below stays 0, as it should for
    // a custom-only view.
    if (customPatchesOnly && !(m.isPatch && m.kind !== 'core')) return false;
    if (coreFolded(m)) { coreHidden++; return false; }
    return true;
  });

  // group by addon, sort rows within a group by load order
  const groups = new Map();
  for (const m of visible) {
    if (!groups.has(m.addon)) groups.set(m.addon, []);
    groups.get(m.addon).push(m);
  }
  for (const arr of groups.values()) arr.sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9));

  // group order: current-model addon → addons with issues → earliest load order
  const groupList = [...groups.entries()].map(([addon, arr]) => ({
    addon, arr,
    kind: arr[0].kind,
    issues: arr.filter((m) => m.issue).length,
    minOrder: Math.min(...arr.map((m) => m.order ?? 1e9)),
  })).sort((a, b) => {
    const ac = a.addon === curAddon, bc = b.addon === curAddon;
    if (ac !== bc) return ac ? -1 : 1;
    if ((a.issues > 0) !== (b.issues > 0)) return a.issues > 0 ? -1 : 1;
    return a.minOrder - b.minOrder;
  });

  elTraceEmpty.classList.add('hidden');
  elTraceWrap.innerHTML = '';

  // Missing-deps banner — imported but never defined (wrong asset bundle),
  // which module_loader.js itself logs as an error. The usual "my widget
  // silently doesn't run" cause.
  if (Array.isArray(s.missing) && s.missing.length) {
    const warn = document.createElement('div');
    warn.className = 'trace-warn';
    warn.innerHTML = `<b>${s.missing.length} missing dependenc${s.missing.length === 1 ? 'y' : 'ies'}</b> `
      + `— imported but never defined (wrong asset bundle?): `
      + s.missing.slice(0, 8).map((n) => `<code>${escHtml(n)}</code>`).join(' ')
      + (s.missing.length > 8 ? ' …' : '');
    elTraceWrap.appendChild(warn);
  }

  const KIND_LABEL = { core: 'core', oca: 'OCA', custom: 'custom', unknown: 'app?' };
  const frag = document.createDocumentFragment();
  for (const g of groupList) {
    const grp = document.createElement('div');
    grp.className = 'tgroup';
    const pinned = g.addon === curAddon && curAddon;
    grp.innerHTML = `
      <div class="tgroup-head">
        <span class="tgroup-caret">▾</span>
        <span class="badge badge-${g.kind}" title="${escHtml(moduleEvidence(g.addon))}">${KIND_LABEL[g.kind]}</span>
        <span class="tgroup-addon" title="${escHtml(g.addon)}">${highlight(escHtml(g.addon || '—'), q)}</span>
        ${pinned ? '<span class="tgroup-pin" title="owns the model you are inspecting">● current</span>' : ''}
        <span class="tgroup-meta">
          ${g.issues ? `<span class="ttag ttag-bad">${g.issues} issue${g.issues === 1 ? '' : 's'}</span>` : ''}
          <span class="ttag">${g.arr.length} module${g.arr.length === 1 ? '' : 's'}</span>
        </span>
      </div>
      <div class="tgroup-body"></div>`;
    const body = grp.querySelector('.tgroup-body');
    for (const m of g.arr) body.appendChild(traceRow(m, q));
    const head = grp.querySelector('.tgroup-head');
    head.addEventListener('click', () => grp.classList.toggle('collapsed'));
    frag.appendChild(grp);
  }
  elTraceWrap.appendChild(frag);

  // Folded-core affordance — shown whenever core rows were actually hidden,
  // including under a restrictive filter. Under "patches" those hidden rows are
  // the framework's own patches, which is precisely the set that was
  // unreachable before: the toggle that reveals them is right here.
  if (!showCore && coreHidden) {
    const line = document.createElement('div');
    line.className = 'tcore-line';
    line.textContent = `+ ${coreHidden} core framework module${coreHidden === 1 ? '' : 's'} hidden — show`;
    line.title = 'Odoo/Enterprise JS. Any that failed are already shown above.';
    line.addEventListener('click', () => { elTraceShowCore.checked = true; renderTrace(); });
    elTraceWrap.appendChild(line);
  }

  if (!groupList.length) {
    const none = document.createElement('div');
    none.className = 'tcore-line';
    none.style.cursor = 'default';
    none.textContent = customPatchesOnly
        ? 'No custom-module patches on this page — nothing outside Odoo core applies patch() here.'
      : issuesOnly && patchesOnly ? 'No patch module failed or got stuck.'
      : issuesOnly ? 'No failed or stuck modules.'
      : patchesOnly ? (showCore
          ? 'No module applies patch() here.'
          : 'No non-core patches — tick “core” to include framework patches.')
      : 'Nothing matches that filter.';
    elTraceWrap.appendChild(none);
  }

  const patchCount = mods.filter((m) => m.isPatch).length;
  elTraceCount.textContent =
    `${s.started || 0} loaded`
    + (s.failed ? ` · ${s.failed} failed` : '')
    + (s.pending ? ` · ${s.pending} stuck` : '')
    + (patchCount ? ` · ${patchCount} patch${patchCount === 1 ? '' : 'es'}` : '')
    + ` · ${s.total || 0} defined`
    + ` · ${visible.length} in ${groupList.length} addon${groupList.length === 1 ? '' : 's'}`;
  elTraceStats.classList.remove('hidden');
  elTraceWrap.classList.remove('hidden');
}

// ══ Tabs / model change ═════════════════════════════════════════════════════
/**
 * The page switched view type without changing model — kanban → form when you
 * click a card, form → list on the breadcrumb, and so on.
 *
 * ⚠️ Nothing else tells the panel about this. The model is unchanged, and the
 * webclient does not re-issue get_views (it already holds every arch of the
 * action), so no ODOO_MODEL_UPDATED arrives and the Views tab kept showing the
 * kanban's inheritance chain — with the Fields "Widget" column reading widgets
 * off the same stale arch. content_script.js now watches the action manager and
 * reports the switch; this drops exactly the two caches that are keyed on the
 * view type. Map, Access and Triggers are model-level and are left alone.
 */
function onPageViewType(msg, sender) {
  const tabId = sender?.tab?.id;
  if (tabCtx.tabId != null && tabId != null && tabId !== tabCtx.tabId) return;
  if (!ctx.model || msg.origin !== ctx.origin) return;
  if (pinnedModel) return;                  // exploring the Map — the page is not ours to follow
  const vt = msg.viewType;
  if (typeof vt !== 'string' || vt === pageViewType) return;
  pageViewType = vt;

  // Invalidate against what the panel actually holds, not just the previous
  // report: the first observer attach reports the type already in use, and
  // re-fetching an arch we just read would be pointless traffic.
  if (archWidgetsType && archWidgetsType !== vt) widgetsStale = true;
  if (viewsData && viewsViewType !== vt) viewsData = null;

  if (activeTab === 'views' && !viewsData) loadViews();
  else if (activeTab === 'fields' && widgetsStale) refreshWidgets();
}

/** Re-read the Widget column against the view type now on screen. Cheap: one
 *  get_views for the arch; the field list itself is not re-fetched. */
async function refreshWidgets() {
  widgetsStale = false;
  archWidgets = null;
  archWidgetsModel = null;
  archWidgetsType = null;
  if (!allFields.length) return;            // not loaded yet — ensureFields() will do it
  await ensureArchWidgets();
  renderFields();
}

function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('hidden', p.id !== `pane-${tab}`));
  ensureTabLoaded();
  if (tab === 'map' && erdRedraw) requestAnimationFrame(erdRedraw);
}

async function ensureTabLoaded() {
  if (activeTab === 'trace') { if (!traceData) loadTrace(); else renderTrace(); return; }
  if (!ctx.model || !ctx.origin) return;
  if (activeTab === 'rpc') { renderRpc(); return; }   // live log; no session needed
  if (!(await ensureOdoo())) {
    showPaneEmpty(activeTab,
      'This origin does not answer like an Odoo server, or you are logged out.'
      + '<br /><small>No further requests were sent.</small>');
    return;
  }
  if (activeTab === 'fields' && !allFields.length) loadFields();
  else if (activeTab === 'fields' && widgetsStale) refreshWidgets();
  else if (activeTab === 'map' && !mapRendered) loadMap();
  else if (activeTab === 'views' && !viewsData) loadViews();
  else if (activeTab === 'access' && !accessData) loadAccess();
  else if (activeTab === 'triggers' && !triggersData) loadTriggers();
}

/**
 * Everything cached here is a property of ONE Odoo server: the field schema, the
 * module→kind map, group names, and the resolved version-specific field names.
 * Carrying them across a switch to a second instance produced silently wrong
 * badges and stale "Invalid field" decisions. Origin change → drop the lot.
 */
function resetServerCaches() {
  _fieldsCache.clear();
  moduleKind = null;
  moduleMeta = null;
  odooAuthorTokens = new Set();   // learned from base/web/mail on the NEXT server
  groupNames = new Map();
  myGroupIds = new Set();
  viewGroupsField = undefined;
  ruleGroupsField = undefined;
  aclGroupField = undefined;
  archWidgets = null;
  archWidgetsModel = null;
  archWidgetsType = null;
  widgetsStale = false;
  pageViewType = null;     // a different server means a different screen
  extrasAvailable = true;
  extrasWarned = false;    // the next server may well have Technical access
}

async function onModel(model, origin, viewId, tabId) {
  if (!MODEL_RE.test(model || '') || !/^https?:\/\//.test(origin || '')) return;

  if (origin !== ctx.origin) {
    rpcLog = [];                            // new page → fresh RPC monitor
    resetServerCaches();
    setPinned(false);                       // a pin is meaningless on another server
    modelHistory = [];
  }

  const changed = model !== ctx.model || origin !== ctx.origin;
  ctx = {
    model,
    origin,
    viewId: viewId || (changed ? null : ctx.viewId),
    tabId: tabId || (changed ? null : ctx.tabId) || tabCtx.tabId || null,
  };
  if (!changed && !viewId) return ensureTabLoaded();

  allFields = [];
  viewsData = null;
  accessData = null;
  triggersData = null;
  mapRendered = false;
  widgetsStale = false;      // ensureFields() re-reads the arch for the new model
  btnExport.disabled = true;

  elModel.textContent = model;
  elModel.title = model;
  btnRefresh.disabled = false;
  btnCopyModel.disabled = false;

  ensureTabLoaded();
}

function refreshCurrent() {
  if (activeTab === 'trace') { traceData = null; loadTrace(); return; }
  if (!ctx.model) return;
  if (activeTab === 'fields') { allFields = []; archWidgets = null; archWidgetsModel = null; archWidgetsType = null; loadFields(); }
  else if (activeTab === 'map') { allFields = []; mapRendered = false; loadMap(); }
  else if (activeTab === 'views') { viewsData = null; loadViews(); }
  else if (activeTab === 'access') { accessData = null; loadAccess(); }
  else if (activeTab === 'triggers') { triggersData = null; loadTriggers(); }
  else if (activeTab === 'rpc') { renderRpc(); }
}

// ══ Zoom ════════════════════════════════════════════════════════════════════
const ZOOMS = [0.85, 1, 1.15, 1.3, 1.45];
let zoomIdx = 1;

function applyZoom(save = true) {
  document.documentElement.style.setProperty('--zoom', ZOOMS[zoomIdx]);
  if (save) chrome.storage.local.set({ ui_zoom: zoomIdx });
  if (activeTab === 'map' && erdRedraw) requestAnimationFrame(erdRedraw);
}

// ══ Permission gate ═════════════════════════════════════════════════════════
/**
 * Chrome match patterns cannot contain a port — `http://localhost:8069/*` is
 * invalid and would throw. Host-only patterns cover every port on that host,
 * which is what we want for on-prem Odoo (8069 / 8072 / behind a proxy on 443).
 */
function permPattern(origin) {
  const u = new URL(origin);
  return `${u.protocol}//${u.hostname}/*`;
}

async function hasPerm(origin) {
  if (!origin) return false;
  try {
    return await chrome.permissions.contains({ origins: [permPattern(origin)] });
  } catch {
    return false;
  }
}

function setGate(on) {
  elGate.classList.toggle('hidden', !on);
  elTabs.classList.toggle('hidden', on);
  document.querySelectorAll('.pane').forEach((p) => {
    if (on) p.classList.add('hidden');
    else p.classList.toggle('hidden', p.id !== `pane-${activeTab}`);
  });
}

function showGate({ title, msg, host, enable = false, reload = false, options = false }) {
  elGateTitle.textContent = title;
  elGateMsg.textContent = msg;
  elGateHost.textContent = host || '';
  elGateHost.style.display = host ? '' : 'none';
  btnEnable.classList.toggle('hidden', !enable);
  btnReload.classList.toggle('hidden', !reload);
  btnOptions.classList.toggle('hidden', !options);
  setGate(true);
}

/** Decide what the panel should show right now. */
async function route() {
  const { odoo_tab } = await chrome.storage.session.get('odoo_tab');
  if (odoo_tab) tabCtx = odoo_tab;

  // Model state is stored per tab (see background.js). Read the slot belonging
  // to the tab this panel was opened from, so a second Odoo tab in another
  // window cannot re-point the panel at a different instance.
  let odoo_current = null;
  if (tabCtx.tabId != null) {
    const key = `odoo_current:${tabCtx.tabId}`;
    odoo_current = (await chrome.storage.session.get(key))[key] || null;
  }

  // 1. a model was detected on a granted host → normal operation
  if (odoo_current?.model && await hasPerm(odoo_current.origin)) {
    setGate(false);
    // Self-heal a tab whose interceptor is missing/stale (opened before the grant,
    // or after an extension reload). Fire-and-forget: pageRpc's retry backstops it.
    injectScripts(odoo_current.tabId || tabCtx.tabId);
    return onModel(odoo_current.model, odoo_current.origin, odoo_current.viewId, odoo_current.tabId);
  }

  // 2. we know which tab the user clicked on
  if (tabCtx.origin) {
    if (await hasPerm(tabCtx.origin)) {
      // Host is granted but nothing has been detected — often the tab predates the
      // grant and never got the interceptor. Wake it up so the next interaction is
      // caught without a reload.
      injectScripts(tabCtx.tabId);
      return showGate({
        title: 'Waiting for Odoo',
        msg: 'This host is enabled, but no Odoo request has been seen yet. Open a record — or reload the page.',
        host: new URL(tabCtx.origin).host,
        reload: true,
      });
    }
    return showGate({
      title: 'Enable on this site',
      msg: 'X-Ray needs read access to this host to see the Odoo webclient\u2019s own requests. It is granted only for this host, and you can revoke it any time.',
      host: new URL(tabCtx.origin).host,
      enable: true,
      options: true,
    });
  }

  // 3. panel opened without a known tab
  showGate({
    title: 'Open an Odoo tab',
    msg: 'Go to your Odoo instance and click the X-Ray icon in the toolbar.',
    options: true,
  });
}

async function enableSite() {
  if (!tabCtx.origin) return;
  const pattern = permPattern(tabCtx.origin);

  let granted = false;
  try {
    granted = await chrome.permissions.request({ origins: [pattern] });
  } catch {
    return showGate({
      title: 'Grant access from the options page',
      msg: 'Chrome would not show the permission prompt here. Open "Manage sites" and add this host there.',
      host: new URL(tabCtx.origin).host,
      options: true,
    });
  }
  if (!granted) return;

  // Registration for future page loads happens in background.js
  // (permissions.onAdded). Inject into the page open right now, both worlds, so
  // the user doesn't have to reload. Page may still need a reload if it is not
  // scriptable yet — the button below covers it.
  if (tabCtx.tabId) await injectScripts(tabCtx.tabId);

  showGate({
    title: 'Enabled',
    msg: 'Click any record or menu in Odoo and the panel will pick up the model. If nothing appears, reload the page.',
    host: new URL(tabCtx.origin).host,
    reload: true,
  });
}

// ══ Wiring ══════════════════════════════════════════════════════════════════
document.querySelectorAll('.tab').forEach((b) =>
  b.addEventListener('click', () => switchTab(b.dataset.tab)));

$('btn-zoom-in').addEventListener('click', () => { zoomIdx = Math.min(zoomIdx + 1, ZOOMS.length - 1); applyZoom(); });
$('btn-zoom-out').addEventListener('click', () => { zoomIdx = Math.max(zoomIdx - 1, 0); applyZoom(); });

btnRefresh.addEventListener('click', refreshCurrent);
btnCopyModel.addEventListener('click', () => copyText(ctx.model));
btnUnpin.addEventListener('click', unpinAndFollowPage);
btnExport.addEventListener('click', exportCSV);

btnEnable.addEventListener('click', enableSite);
btnOptions.addEventListener('click', () => chrome.runtime.openOptionsPage());
btnReload.addEventListener('click', () => {
  if (tabCtx.tabId) chrome.tabs.reload(tabCtx.tabId);
});

elMapBack.addEventListener('click', mapBack);

elRpcRecord.addEventListener('click', toggleRpcRecord);
elRpcClear.addEventListener('click', clearRpc);
elRpcSearch.addEventListener('input', renderRpc);

elTraceRefresh.addEventListener('click', () => { traceData = null; loadTrace(); });
elTraceSearch.addEventListener('input', () => { if (traceData) renderTrace(); });
elTraceIssues.addEventListener('change', () => { if (traceData) renderTrace(); });
elTraceShowCore.addEventListener('change', () => { if (traceData) renderTrace(); });
elTracePatches.addEventListener('change', () => { if (traceData) renderTrace(); });
elTraceCustomPatches.addEventListener('change', () => { if (traceData) renderTrace(); });

elMapWrap.addEventListener('mouseover', (e) => {
  const box = e.target.closest('.erd-tbox');
  const row = e.target.closest('.erd-row[data-target]');
  highlightErd((box ? box.dataset.tname : (row ? row.dataset.target : '')) || null);
});
elMapWrap.addEventListener('mouseout', () => highlightErd(null));

searchInput.addEventListener('input', renderFields);
elViewSearch.addEventListener('input', renderViews);
elShowInactive.addEventListener('change', renderViews);

typeChips.forEach((cb) => cb.addEventListener('change', () => {
  activeTypes = new Set([...typeChips].filter((c) => c.checked).map((c) => c.value));
  renderFields();
}));

// delegated: copy + cross-reference field → views
document.addEventListener('click', (e) => {
  const copy = e.target.closest('.copy-btn');
  if (copy) {
    e.stopPropagation();
    copyText(copy.dataset.copy);
    const prev = copy.textContent;
    copy.textContent = '✓';
    setTimeout(() => { copy.textContent = prev; }, 1200);
    return;
  }
  const xref = e.target.closest('.xref-btn');
  if (xref) {
    e.stopPropagation();
    elViewSearch.value = xref.dataset.xref;
    switchTab('views');
    if (viewsData) renderViews();
    return;
  }
  const mapChip = e.target.closest('.erd-tbox');
  if (mapChip && mapChip.dataset.model) {
    e.stopPropagation();
    navigateModel(mapChip.dataset.model);
  }
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === 'ODOO_MODEL_UPDATED' && msg.model) {
    // Another Odoo tab is not this panel's business.
    if (tabCtx.tabId != null && msg.tabId != null && msg.tabId !== tabCtx.tabId) return;
    // Pinned (exploring from the Map) → the page may navigate all it likes.
    if (pinnedModel && msg.model !== ctx.model) return;
    setGate(false);
    if (msg.model !== ctx.model) { modelHistory = []; updateMapBack(); }
    onModel(msg.model, msg.origin, msg.viewId, msg.tabId);
  } else if (msg.type === 'ODOO_VIEW_TYPE') {
    onPageViewType(msg, sender);
  } else if (msg.type === 'ODOO_TAB_ACTIVE') {
    tabCtx = { tabId: msg.tabId, origin: msg.origin };
    pageViewType = null;                    // another tab, another screen
    setPinned(false);                       // new tab → follow it
    route();
  } else if (msg.type === 'ODOO_RPC_CALL') {
    ingestRpc(msg, sender);
  }
});

// re-route when the user grants/revokes a host from the options page
chrome.permissions.onAdded.addListener(() => route());
chrome.permissions.onRemoved.addListener(() => route());

(async function init() {
  const { ui_zoom } = await chrome.storage.local.get('ui_zoom');
  if (Number.isInteger(ui_zoom)) zoomIdx = ui_zoom;
  applyZoom(false);
  await route();
})();
