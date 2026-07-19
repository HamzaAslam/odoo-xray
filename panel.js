/**
 * Odoo X-Ray — panel.js   (v1.1.0)
 *
 * Three tabs, all driven by the model detected by content_script/rpc_interceptor:
 *   Fields — relational fields (M2O/O2M/M2M) + comodel, DB table, inverse, origin
 *   Views  — every ir.ui.view composing the current form, in RESOLUTION ORDER,
 *            with owning module, xpath targets and group restrictions
 *   Access — ir.model.access + ir.rule for the model, plus the current user's
 *            EFFECTIVE CRUD (answers "why can't I edit this")
 *
 * Version policy (Odoo 14 → 19): nothing is assumed. Every call whose signature
 * changed across versions is a try-chain, newest first, degrading silently:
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
let accessData = null;   // {acls, rules, eff, uid, login}
let triggersData = null; // {auto, srv, cron, con} — each array | null (not readable)
let mapRendered = false;
let modelHistory = [];   // model names, for the Map "back" button
let erdRedraw = null;    // recompute ERD connector lines, or null
let _erdObserver = null;

// RPC monitor
let rpcLog = [];         // ring buffer of {ts, model, method, dur, recs, status}
let rpcRecording = true;
let _rpcRenderQueued = false;
const RPC_MAX = 400;
let session = null;      // {uid, login, version, major}
let moduleKind = null;   // Map<module, 'core'|'oca'|'custom'> — from ir.module.module, else null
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
const modelToTable = (m) => (m ? m.replace(/\./g, '_') : '');

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function highlight(html, query) {
  if (!query) return html;
  const re = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  return html.replace(re, '<mark>$1</mark>');
}

const copyText = (t) => navigator.clipboard.writeText(t || '').catch(() => {});

const copyBtn = (text, title = 'Copy') =>
  `<button class="copy-btn" data-copy="${escHtml(text)}" title="${escHtml(title)}">⎘</button>`;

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
async function injectRelay(tabId) {
  // world defaults to ISOLATED — matches the registered content script.
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content_script.js'] });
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
    // Inject the relay once, then retry.
    try {
      await injectRelay(tabId);
      resp = await chrome.tabs.sendMessage(tabId, message);
    } catch {
      throw new Error('Could not reach the Odoo page — reload the tab and try again.');
    }
  }
  if (!resp) throw new Error('Empty response from the Odoo page — reload the tab.');
  if (!resp.ok) throw new Error(resp.error || 'Request failed on the page.');
  return resp.data;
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

/** module → 'core' | 'oca' | 'custom'. ir.module.module is group_system-gated;
 *  falls back to the static list above when unreadable. */
async function loadModuleKinds() {
  if (moduleKind !== null) return moduleKind;
  try {
    const rows = await searchRead('ir.module.module',
      [['state', '=', 'installed']], ['name', 'author']);
    const map = new Map();
    for (const r of rows) {
      const a = (r.author || '').toLowerCase();
      let kind = 'custom';
      if (a.includes('community association') || a.includes('(oca)')) kind = 'oca';
      else if (a.includes('odoo s.a') || a.includes('odoo sa') || a === 'odoo' || a.startsWith('odoo,') || a.includes('odoo s.a.')) kind = 'core';
      else if (a.includes('odoo')) kind = 'core';
      map.set(r.name, kind);
    }
    moduleKind = map;
  } catch {
    moduleKind = false;   // not readable
  }
  return moduleKind;
}

function kindOf(mod) {
  if (moduleKind && moduleKind.size) return moduleKind.get(mod) || 'custom';
  return CORE_MODULES.has(mod) ? 'core' : 'custom';   // fallback heuristic
}

function getOriginInfo(modules) {
  if (!extrasAvailable) return { label: 'n/a', cls: 'badge-unknown', isCustom: false };
  if (!modules) return { label: '?', cls: 'badge-unknown', isCustom: false };
  const mods = modules.split(',').map((m) => m.trim()).filter(Boolean);
  if (!mods.length) return { label: '?', cls: 'badge-unknown', isCustom: false };
  const nonCore = mods.filter((m) => kindOf(m) !== 'core');
  if (!nonCore.length) return { label: 'core', cls: 'badge-core', isCustom: false };
  const anyOca = nonCore.every((m) => kindOf(m) === 'oca');
  return {
    label: nonCore.join(', '),
    cls: anyOca ? 'badge-oca' : 'badge-custom',
    isCustom: true,
  };
}

// ══ TAB: FIELDS ═════════════════════════════════════════════════════════════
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
    if (f.relation_table) {
      tags.push(`<span class="tag tag-tbl" title="join table">⊕ ${escHtml(f.relation_table)}</span>`);
    } else {
      const guess = `${modelToTable(ctx.model)}_${modelToTable(f.relation)}_rel`;
      tags.push(`<span class="tag tag-tbl tag-auto" title="naming-convention guess — exact name needs Technical access">⊕ ~${escHtml(guess)}</span>`);
    }
    if (f.column1 && f.column2) {
      tags.push(`<span class="tag tag-col" title="FK columns">${escHtml(f.column1)} / ${escHtml(f.column2)}</span>`);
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
          <button class="xref-btn" data-xref="${escHtml(f.name)}" title="Which views touch this field?">⧉</button>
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
      <td class="col-extra">${extraHtml(f)}</td>
      <td class="col-origin">
        <span class="badge ${origin.cls}" title="${escHtml(f.modules || '')}">${escHtml(origin.label)}</span>
      </td>`;
    elBody.appendChild(tr);
  }

  const custom = rows.filter((f) => getOriginInfo(f.modules).isCustom).length;
  elCount.textContent = `${rows.length} field${rows.length !== 1 ? 's' : ''}`;
  elOriginSplit.textContent = custom
    ? `${rows.length - custom} core · ${custom} custom/OCA`
    : `${rows.length} core`;

  elStatsBar.classList.remove('hidden');
  elTableWrap.classList.remove('hidden');
}

function showFieldsEmpty(msg) {
  elFieldsMsg.innerHTML = msg;
  elFieldsEmpty.classList.remove('hidden');
  elTableWrap.classList.add('hidden');
  elStatsBar.classList.add('hidden');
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

  const head = ['field_name', 'label', 'type', 'comodel', 'db_table', 'relation_table',
    'column1', 'column2', 'relation_field', 'required', 'readonly', 'store', 'modules'];
  const body = rows.map((f) => [
    f.name, f.string || '', f.type, f.relation || '', modelToTable(f.relation),
    f.relation_table || '', f.column1 || '', f.column2 || '', f.relation_field || '',
    f.required ? 1 : 0, f.readonly ? 1 : 0, f.store ? 1 : 0, f.modules || '',
  ]);

  const csv = [head, ...body]
    .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))
    .join('\r\n');

  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  Object.assign(document.createElement('a'), {
    href: url, download: `${ctx.model || 'odoo'}_relational_fields.csv`,
  }).click();
  URL.revokeObjectURL(url);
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

/** Resolve the form view actually rendered. Prefer the id captured live from the
 *  page's get_views/load_views RPC; else let the server resolve the default. */
async function resolveViewId() {
  if (ctx.viewId) return ctx.viewId;
  try {                                     // v17+
    const r = await callKw(ctx.model, 'get_views', [[[false, 'form']]], { options: {} });
    return r?.views?.form?.id || null;
  } catch { /* fall through */ }
  try {                                     // v14–v16
    const r = await callKw(ctx.model, 'fields_view_get', [], { view_type: 'form' });
    return r?.view_id || null;
  } catch {
    return null;
  }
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
  hideAlert();
  setLoading(true, 'Resolving view inheritance…');
  elViewsList.classList.add('hidden');
  elViewsStats.classList.add('hidden');
  elViewsEmpty.classList.add('hidden');

  try {
    const gf = await resolveViewGroupsField();
    const VIEW_FIELDS = gf ? [...VIEW_FIELDS_BASE, gf] : VIEW_FIELDS_BASE;
    const gids = (v) => (gf ? (v[gf] || []) : []);   // normalise → always .groups_id

    const vid = await resolveViewId();
    if (!vid) throw new Error('Could not resolve a form view for this model.');

    // 1. chain up through inherit_id (primary ancestors, applied root-first)
    const chain = [];
    let cur = (await callKw('ir.ui.view', 'read', [[vid], VIEW_FIELDS]))[0];
    while (cur) {
      chain.unshift(cur);
      const pid = cur.inherit_id ? cur.inherit_id[0] : null;
      cur = pid ? (await callKw('ir.ui.view', 'read', [[pid], VIEW_FIELDS]))[0] : null;
    }

    // 2. all extension descendants, same model — mirrors the recursive CTE in
    //    ir_ui_view.py::_get_inheriting_views (mode='extension', ORDER BY priority, id)
    const byParent = new Map();
    const seen = new Set(chain.map((v) => v.id));
    let frontier = chain.map((v) => v.id);

    while (frontier.length) {
      const rows = await searchRead('ir.ui.view',
        [['inherit_id', 'in', frontier], ['mode', '=', 'extension'], ['model', '=', ctx.model]],
        VIEW_FIELDS,
        { order: 'priority,id', context: { active_test: false } });
      frontier = [];
      for (const r of rows) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        const pid = r.inherit_id[0];
        if (!byParent.has(pid)) byParent.set(pid, []);
        byParent.get(pid).push(r);
        frontier.push(r.id);
      }
    }

    // 3. flatten: each primary in the chain, then its extension subtree
    const ordered = [];
    const walk = (id, depth) => {
      for (const child of (byParent.get(id) || [])) {
        ordered.push({ ...child, depth });
        walk(child.id, depth + 1);
      }
    };
    for (const p of chain) {
      ordered.push({ ...p, depth: 0 });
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

    await loadModuleKinds();
    await loadGroupNames(ordered.flatMap((v) => gids(v)));

    viewsData = ordered.map((v) => ({
      ...v,
      groups_id: gids(v),
      module: imd[v.id]?.module || null,
      xmlid: imd[v.id] ? `${imd[v.id].module}.${imd[v.id].name}` : null,
      targets: v.mode === 'extension' ? archTargets(v.arch) : [],
      isCurrent: v.id === vid,
    }));

    renderViews();
  } catch (err) {
    viewsData = null;
    elViewsMsg.innerHTML = `⚠️ ${escHtml(err.message)}<br /><small>ir.ui.view read access is required (Settings › Technical).</small>`;
    elViewsEmpty.classList.remove('hidden');
  } finally {
    setLoading(false);
  }
}

function renderViews() {
  if (!viewsData) return;
  const q = elViewSearch.value.trim().toLowerCase();
  const showInactive = elShowInactive.checked;

  const rows = viewsData.filter((v) => {
    if (!v.active && !showInactive) return false;
    if (!q) return true;
    return `${v.name} ${v.xmlid || ''} ${v.module || ''} ${v.arch || ''}`.toLowerCase().includes(q);
  });

  if (!rows.length) {
    elViewsList.classList.add('hidden');
    elViewsStats.classList.add('hidden');
    elViewsMsg.innerHTML = q
      ? `No view in this form touches <code>${escHtml(q)}</code>.`
      : 'No views found.';
    elViewsEmpty.classList.remove('hidden');
    return;
  }

  elViewsEmpty.classList.add('hidden');
  elViewsList.innerHTML = '';

  rows.forEach((v, i) => {
    const kind = v.module ? kindOf(v.module) : null;
    const modCls = kind === 'custom' ? 'vmod' : kind === 'oca' ? 'vmod' : '';
    const groups = (v.groups_id || []).map((g) => groupNames.get(g) || `#${g}`);

    const targets = (q ? v.targets.filter((t) => `${t.sel} ${t.pos}`.toLowerCase().includes(q)) : v.targets);
    const shown = targets.slice(0, 6);

    const div = document.createElement('div');
    div.className = `vrow${v.isCurrent ? ' is-current' : ''}${v.active ? '' : ' is-inactive'}${q ? ' is-hit' : ''}`;
    div.style.paddingLeft = `calc(0.6rem + ${v.depth * 0.75}rem)`;
    div.innerHTML = `
      <div class="vrow-head">
        <span class="vseq">${i + 1}.</span>
        <span class="vname" title="${escHtml(v.name)}">${highlight(escHtml(v.name), q)}</span>
        ${copyBtn(v.xmlid || String(v.id), 'Copy external ID')}
      </div>
      <div class="vxml">
        ${v.xmlid
          ? `<span class="${modCls}">${escHtml(v.module)}</span>.${escHtml(v.xmlid.slice(v.module.length + 1))}`
          : `<span class="vmod">no external ID</span>`} <span style="opacity:.6">· id ${v.id}</span>
      </div>
      <div class="vmeta">
        <span class="vtag ${v.mode === 'primary' ? 'vtag-primary' : 'vtag-ext'}">${escHtml(v.mode)}</span>
        <span class="vtag">prio ${v.priority}</span>
        ${v.isCurrent ? '<span class="vtag vtag-primary">rendered</span>' : ''}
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

  elViewsCount.textContent = `${rows.length} view${rows.length !== 1 ? 's' : ''} compose this form`;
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
 *  v14–17: check_access_rights(op, raise_exception=False) (@api.model → args = [op]). */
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

    const [acls, rules] = await Promise.all([
      searchRead('ir.model.access', [['model_id.model', '=', ctx.model]],
        ['name', 'group_id', 'perm_read', 'perm_write', 'perm_create', 'perm_unlink', 'active'],
        { context: { active_test: false } }).catch(() => null),
      searchRead('ir.rule', [['model_id.model', '=', ctx.model]],
        ['name', 'groups', 'domain_force', 'perm_read', 'perm_write', 'perm_create', 'perm_unlink', 'active'],
        { context: { active_test: false } }).catch(() => null),
    ]);

    if (acls === null && rules === null) {
      throw new Error('ir.model.access / ir.rule are not readable for this user.');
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

    accessData = { acls, rules, eff, imd };
    renderAccess();
  } catch (err) {
    accessData = null;
    elAccessMsg.innerHTML = `⚠️ ${escHtml(err.message)}<br /><small>Needs Settings › Technical access.</small>`;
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
  const { acls, rules, eff, imd } = accessData;

  elEffChips.innerHTML = ['read', 'write', 'create', 'unlink'].map((o) => permChip(o, eff[o])).join('');
  elEffUser.textContent = session?.login ? `uid ${session.uid} · ${session.login}` : '';
  elAccessEff.classList.remove('hidden');

  // ── ir.model.access
  elAclList.innerHTML = '';
  if (!acls) {
    elAclList.innerHTML = '<div class="arow"><span class="agroup">not readable for this user</span></div>';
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
    elRuleList.innerHTML = '<div class="arow"><span class="agroup">not readable for this user</span></div>';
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

/** Re-point the whole panel at a linked model (does NOT navigate the browser). */
function navigateModel(target) {
  if (!MODEL_RE.test(target) || target === ctx.model) return;
  modelHistory.push(ctx.model);
  onModel(target, ctx.origin, null, ctx.tabId);   // stays on the Map tab
}

function mapBack() {
  const prev = modelHistory.pop();
  updateMapBack();
  if (prev) onModel(prev, ctx.origin, null, ctx.tabId);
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
      safeSearchRead('ir.actions.server', [['model_id.model', '=', model]],
        ['name', 'state', 'usage', 'code']).catch(() => null),
      safeSearchRead('ir.cron', [['model_id.model', '=', model]],
        ['name', 'active', 'interval_number', 'interval_type', 'nextcall'],
        { context: { active_test: false } }).catch(() => null),
      safeSearchRead('ir.model.constraint', [['model.model', '=', model]],
        ['name', 'type', 'definition', 'message']).catch(() => null),
    ]);

    // Drop server actions that are really crons / automations (listed separately).
    const srvClean = Array.isArray(srv)
      ? srv.filter((a) => !a.usage || a.usage === 'ir_actions_server')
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

  elTrigWrap.appendChild(trigSection('ir.actions.server', 'server actions (standalone)', srv, (a) => {
    const isCode = a.state === 'code' || (!a.state && a.code);
    return `
      <div class="arow">
        <div class="arow-head">
          <span class="aname">${escHtml(a.name)}</span>
          ${trigBadge(a.state || 'action', 'tb-state')}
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
function ingestRpc(msg) {
  if (!rpcRecording) return;
  if (msg.origin !== ctx.origin) return;
  if (typeof msg.method !== 'string' || !MODEL_RE.test(msg.model || '')) return;
  rpcLog.push({
    ts: Date.now(),
    model: msg.model,
    method: msg.method,
    dur: Number.isFinite(msg.dur) ? msg.dur : null,
    recs: Number.isInteger(msg.recs) ? msg.recs : null,
    status: msg.status === 'error' ? 'error' : 'ok',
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
        <span class="rpc-method">${escHtml(r.method)}${nplus ? '<span class="rpc-nplus" title="fired repeatedly — possible N+1">N+</span>' : ''}</span>
        <code class="rpc-model">${escHtml(r.model)}</code>
        <span class="rpc-dur ${durClass(r.dur)}">${dur}</span>
        <span class="rpc-recs" title="records returned">${recs}</span>
      </div>`;
  }).join('');
  elRpcWrap.classList.remove('hidden');
}

function toggleRpcRecord() { rpcRecording = !rpcRecording; renderRpc(); }
function clearRpc() { rpcLog = []; renderRpc(); }

// ══ Tabs / model change ═════════════════════════════════════════════════════
function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('hidden', p.id !== `pane-${tab}`));
  ensureTabLoaded();
  if (tab === 'map' && erdRedraw) requestAnimationFrame(erdRedraw);
}

async function ensureTabLoaded() {
  if (!ctx.model || !ctx.origin) return;
  if (activeTab === 'rpc') { renderRpc(); return; }   // live log; no session needed
  if (!(await ensureOdoo())) {
    showFieldsEmpty('This origin does not answer like an Odoo server, or you are logged out.<br /><small>No further requests were sent.</small>');
    return;
  }
  if (activeTab === 'fields' && !allFields.length) loadFields();
  else if (activeTab === 'map' && !mapRendered) loadMap();
  else if (activeTab === 'views' && !viewsData) loadViews();
  else if (activeTab === 'access' && !accessData) loadAccess();
  else if (activeTab === 'triggers' && !triggersData) loadTriggers();
}

const MODEL_RE = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;

async function onModel(model, origin, viewId, tabId) {
  if (!MODEL_RE.test(model || '') || !/^https?:\/\//.test(origin || '')) return;

  if (origin !== ctx.origin) rpcLog = [];   // new page → fresh RPC monitor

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
  btnExport.disabled = true;

  elModel.textContent = model;
  elModel.title = model;
  btnRefresh.disabled = false;
  btnCopyModel.disabled = false;

  ensureTabLoaded();
}

function refreshCurrent() {
  if (!ctx.model) return;
  if (activeTab === 'fields') { allFields = []; loadFields(); }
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
  const { odoo_current, odoo_tab } = await chrome.storage.session.get(['odoo_current', 'odoo_tab']);
  if (odoo_tab) tabCtx = odoo_tab;

  // 1. a model was detected on a granted host → normal operation
  if (odoo_current?.model && await hasPerm(odoo_current.origin)) {
    setGate(false);
    return onModel(odoo_current.model, odoo_current.origin, odoo_current.viewId, odoo_current.tabId);
  }

  // 2. we know which tab the user clicked on
  if (tabCtx.origin) {
    if (await hasPerm(tabCtx.origin)) {
      return showGate({
        title: 'Waiting for Odoo',
        msg: 'This host is enabled, but no Odoo request has been seen yet. Open a record — or reload the page.',
        host: new URL(tabCtx.origin).host,
        reload: true,
      });
    }
    return showGate({
      title: 'Enable on this site',
      msg: 'Inspector needs read access to this host to see the Odoo webclient\u2019s own requests. It is granted only for this host, and you can revoke it any time.',
      host: new URL(tabCtx.origin).host,
      enable: true,
      options: true,
    });
  }

  // 3. panel opened without a known tab
  showGate({
    title: 'Open an Odoo tab',
    msg: 'Go to your Odoo instance and click the Inspector icon in the toolbar.',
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

  // Register for future page loads happens in background.js (permissions.onAdded).
  // Inject into the page that is open right now so the user doesn't have to reload.
  if (tabCtx.tabId) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tabCtx.tabId }, files: ['rpc_interceptor.js'], world: 'MAIN',
      });
      await chrome.scripting.executeScript({
        target: { tabId: tabCtx.tabId }, files: ['content_script.js'],
      });
    } catch { /* page may need a reload — the button below covers it */ }
  }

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

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'ODOO_MODEL_UPDATED' && msg.model) {
    setGate(false);
    if (msg.model !== ctx.model) { modelHistory = []; updateMapBack(); }
    onModel(msg.model, msg.origin, msg.viewId, msg.tabId);
  } else if (msg.type === 'ODOO_TAB_ACTIVE') {
    tabCtx = { tabId: msg.tabId, origin: msg.origin };
    route();
  } else if (msg.type === 'ODOO_RPC_CALL') {
    ingestRpc(msg);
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
