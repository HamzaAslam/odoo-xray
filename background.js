/**
 * Odoo X-Ray — background.js (MV3 service worker)
 *
 * v2.0 permission model — nothing is granted at install time.
 *   • manifest has NO host_permissions → the install prompt shows no site access
 *   • the user clicks "Enable" for one Odoo host in the side panel
 *   • chrome.permissions.request() grants that host only
 *   • we then register the two content scripts for that host with
 *     chrome.scripting.registerContentScripts() (persisted across sessions)
 *   • revoking the host in chrome://extensions or the options page unregisters them
 *
 * activeTab is used for one thing only: when the user clicks the toolbar icon we
 * read the URL of THAT tab, so the panel knows which host to offer to enable.
 */

'use strict';

const MODEL_RE = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;

const SCRIPT_DEFS = (origins) => ([
  {
    id: 'odoo-rpc-main',
    matches: origins,
    js: ['rpc_interceptor.js'],
    world: 'MAIN',              // must be MAIN: Odoo's bundle calls the PAGE's fetch
    runAt: 'document_start',
    allFrames: false,
    persistAcrossSessions: true,
  },
  {
    id: 'odoo-relay',
    matches: origins,
    js: ['content_script.js'],
    world: 'ISOLATED',
    runAt: 'document_start',
    allFrames: false,
    persistAcrossSessions: true,
  },
]);

async function grantedOrigins() {
  const { origins = [] } = await chrome.permissions.getAll();
  return origins.filter((o) => /^https?:\/\//.test(o));
}

/**
 * Refresh the page scripts in tabs ALREADY open on a granted origin.
 *
 * registerContentScripts() only affects FUTURE navigations, so on an extension
 * reload/update every open Odoo tab keeps its previously-injected ISOLATED relay
 * — whose chrome.* is now invalidated. The MAIN interceptor keeps firing, but the
 * dead relay drops every model announcement, so the panel silently freezes on the
 * last model it saw (e.g. ir.ui.view from the Technical › Views screen) until the
 * page is hard-reloaded. Re-injecting here — both worlds, idempotent on the page
 * via the __odooXrayRpcPatched / __odooInspectorRelay guards — reconnects them so
 * continued navigation is tracked without that manual reload.
 *
 * Note: the model itself only re-announces on the next RPC the page makes (a
 * click, a view switch); an idle already-loaded page keeps the panel's last model
 * until then. That is inherent — on Odoo 17+ the model is not in the DOM or URL,
 * so it can only be learned from a captured request.
 */
async function injectIntoOpenTabs(origins) {
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: origins }); } catch { return; }  // host perm covers these tabs
  for (const tab of tabs) {
    if (!tab.id) continue;
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['rpc_interceptor.js'], world: 'MAIN' });
    } catch { /* not scriptable, or already patched */ }
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content_script.js'] });
    } catch { /* not scriptable, or already present */ }
  }
}

/** Registered content scripts always mirror exactly the granted origins. */
async function syncContentScripts() {
  try {
    const existing = await chrome.scripting.getRegisteredContentScripts();
    if (existing.length) {
      await chrome.scripting.unregisterContentScripts({ ids: existing.map((s) => s.id) });
    }
    const origins = await grantedOrigins();
    if (origins.length) {
      await chrome.scripting.registerContentScripts(SCRIPT_DEFS(origins));
      await injectIntoOpenTabs(origins);   // reconnect tabs open since before this (re)load
    }
  } catch (err) {
    console.warn('[Odoo X-Ray] content script sync failed:', err);
  }
}

chrome.runtime.onInstalled.addListener(syncContentScripts);
chrome.runtime.onStartup.addListener(syncContentScripts);
chrome.permissions.onAdded.addListener(syncContentScripts);
chrome.permissions.onRemoved.addListener(syncContentScripts);

// ── Toolbar click → open the panel, tell it which tab/origin we're on ────────
chrome.action.onClicked.addListener(async (tab) => {
  // Must be called inside the user-gesture window — no awaits before this line.
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});

  let url = tab.url;                       // present because of activeTab
  if (!url) {
    try {
      const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
      url = t?.url;
    } catch { /* ignore */ }
  }

  let origin = null;
  try {
    if (url) {
      const u = new URL(url);
      if (u.protocol === 'http:' || u.protocol === 'https:') origin = u.origin;
    }
  } catch { /* ignore */ }

  const payload = { tabId: tab.id, origin };
  await chrome.storage.session.set({ odoo_tab: payload });
  chrome.runtime.sendMessage({ type: 'ODOO_TAB_ACTIVE', ...payload }).catch(() => {});
});

// ── Model relay from the content script ─────────────────────────────────────
// SECURITY: a hostile page can spoof the CustomEvent our MAIN-world script
// listens to, so everything arriving here is untrusted. The model is re-validated
// and the origin is taken from sender.origin (set by Chrome, not by the page) so a
// page cannot point the panel at a third-party host.
//
// 2.8.1 — the detected model is stored PER TAB. It used to live in a single
// `odoo_current` key, so with two Odoo tabs open (prod + staging is the normal
// case) the panel showed whichever tab last happened to fire an RPC, and the
// two instances' schemas got mixed. The panel reads the key for the tab it was
// opened from; keys die with their tab.
const currentKey = (tabId) => `odoo_current:${tabId}`;

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type !== 'ODOO_MODEL_DETECTED') return;

  const tabId = sender?.tab?.id;
  if (!tabId || typeof msg.model !== 'string' || !MODEL_RE.test(msg.model)) return;

  let origin;
  try {
    origin = sender.origin || new URL(sender.url).origin;
  } catch { return; }
  if (!/^https?:\/\//.test(origin)) return;

  const payload = {
    model: msg.model,
    viewId: Number.isInteger(msg.viewId) ? msg.viewId : null,
    origin,
    tabId,
  };

  chrome.storage.session.set({ [currentKey(tabId)]: payload });
  chrome.runtime
    .sendMessage({ type: 'ODOO_MODEL_UPDATED', ...payload })
    .catch(() => { /* panel closed — storage covers it */ });
});

// Session storage is memory-backed but a long-lived browser accumulates one key
// per Odoo tab ever opened; drop each when its tab goes away.
chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(currentKey(tabId)).catch(() => {});
});
