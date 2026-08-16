/**
 * Odoo X-Ray — content_script.js   (ISOLATED world)
 *
 * Three jobs, all requiring the PAGE's origin:
 *
 *  A. Model detection
 *     1. URL hash               → v14–v16 (#model=sale.order)
 *     2. rpc_interceptor relay  → v17–v19 (MAIN world patches the page's real
 *        fetch/XHR; an isolated content script cannot see it — see that file)
 *
 *  B. RPC proxy for the side panel
 *     The panel document runs on the chrome-extension:// origin, so its own
 *     fetch() to Odoo is CROSS-ORIGIN + a third-party-cookie context. That is
 *     fine on localhost but hosted Odoo (*.odoo.com, runbot: CORP headers,
 *     3p-cookie blocking, stricter CORS) rejects it. This script runs ON the
 *     Odoo page, so a fetch to the page's own origin is SAME-ORIGIN: no CORS,
 *     first-party session cookie, identical behaviour everywhere.
 *
 *  C. Monitor control relay (2.4) — forwards the panel's record/pause state into
 *     the MAIN world so a paused monitor costs the page nothing.
 *
 * Guarded by window.__odooInspectorRelay so a re-injection (panel inject+retry,
 * or a race with the persisted registration) does not add duplicate listeners.
 */

if (!window.__odooInspectorRelay) {
  window.__odooInspectorRelay = true;

  // SECURITY: the CustomEvent below travels through the page's own window, so ANY
  // script on the page can fire it — treat the payload as untrusted (background.js
  // and panel.js re-validate; the panel only talks to an origin that answers like
  // a real Odoo server). Worst case a hostile page makes the panel query its OWN
  // origin, which leaks nothing: cookies are attached by the browser per-origin.
  const MODEL_RE = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;

  // ── READ-ONLY ENFORCEMENT (2.4) ───────────────────────────────────────────
  // "It reads only. It never changes your data." used to be a convention: this
  // proxy would forward ANY /web/* POST, including call_kw with write/unlink.
  // Only our own extension pages can reach it (external messaging is off), so it
  // was never page-exploitable — but a documented guarantee should be enforced in
  // code, not in prose. These two allowlists are the whole guarantee; every RPC
  // the panel makes is in them. Adding a write method here is the only way to
  // make X-Ray capable of writing, which makes that a visible, reviewable diff.
  const ALLOWED_PATHS = new Set([
    '/web/dataset/call_kw',
    '/web/session/get_session_info',
  ]);
  const READ_METHODS = new Set([
    'read', 'search_read', 'search_count', 'fields_get',
    'get_views', 'get_view', 'load_views', 'fields_view_get',
    'has_access', 'check_access_rights',
  ]);

  // ── Active view type (form/list/kanban/…) from the page DOM ───────────────
  // The Views tab must reflect what is actually rendered, not always 'form'.
  // Odoo's controller root carries `o_<type>_view` (+ `o_view_controller` since
  // v16); these class names are stable v14–19. Form is checked first so a form
  // with an embedded list/kanban still reports 'form'. null → caller falls back.
  const VIEW_TYPES = ['form', 'list', 'kanban', 'pivot', 'graph', 'calendar',
                      'activity', 'map', 'gantt', 'cohort', 'hierarchy', 'grid'];
  function activeViewType() {
    try {
      const scope = document.querySelector('.o_action_manager') || document;
      const ctrl = scope.querySelector('.o_view_controller');   // v16+ precise root
      if (ctrl) for (const t of VIEW_TYPES) if (ctrl.classList.contains(`o_${t}_view`)) return t;
      for (const t of VIEW_TYPES) if (scope.querySelector(`.o_${t}_view`)) return t;  // v14–15 / fallback
    } catch { /* ignore */ }
    return null;
  }

  // ── View-type watcher ─────────────────────────────────────────────────────
  // Switching kanban → form inside the same action changes nothing the panel can
  // otherwise see: the model is identical, and the webclient does NOT re-issue
  // get_views because it already holds both archs from the action load — so no
  // RPC announces the switch, and send() above would dedupe it anyway. The Views
  // tab and the Fields "Widget" column are both keyed on the view type, so
  // without this the panel kept showing the kanban's inheritance chain while a
  // form was on screen.
  //
  // Odoo's action manager swaps the controller root wholesale on a view switch,
  // and that root is a DIRECT child of `.o_action_manager` on every version
  // 14–19. childList on that one node is therefore the whole signal, and it
  // costs nothing: none of the subtree churn a kanban render produces reaches
  // the observer.
  let _viewType = null;
  let _vtTimer = null;

  function pushViewType() {
    const vt = activeViewType();
    if (!vt || vt === _viewType) return;   // null = mid-switch; don't flap the panel
    _viewType = vt;
    chrome.runtime.sendMessage({
      type: 'ODOO_VIEW_TYPE',
      viewType: vt,
      origin: window.location.origin,
    }).catch(() => { /* panel closed */ });
  }

  function scheduleViewTypeCheck() {
    if (_vtTimer) return;                  // coalesce a burst of mutations
    _vtTimer = setTimeout(() => { _vtTimer = null; pushViewType(); }, 250);
  }

  let _vtObserver = null;
  let _vtRoot = null;
  function ensureViewObserver() {
    try {
      const root = document.querySelector('.o_action_manager');
      if (!root || root === _vtRoot) return;      // absent (still booting) or already watched
      if (_vtObserver) _vtObserver.disconnect();  // SPA replaced the container
      _vtRoot = root;
      _vtObserver = new MutationObserver(scheduleViewTypeCheck);
      _vtObserver.observe(root, { childList: true });
      scheduleViewTypeCheck();
    } catch { /* never break the page */ }
  }

  // The script runs at document_start, so the action manager does not exist yet.
  // Attach on DOM ready and again on the events that prove the webclient is
  // alive — cheap, since ensureViewObserver() is a no-op once attached.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ensureViewObserver, { once: true });
  } else {
    ensureViewObserver();
  }
  setTimeout(ensureViewObserver, 1500);

  let _last = { model: null, viewId: null };

  function send(model, viewId) {
    if (typeof model !== 'string' || !MODEL_RE.test(model)) return;
    if (viewId != null && !Number.isInteger(viewId)) viewId = null;
    if (model === _last.model && (viewId || null) === _last.viewId) return;
    _last = { model, viewId: viewId || null };
    chrome.runtime.sendMessage({
      type: 'ODOO_MODEL_DETECTED',
      model,
      viewId: viewId || null,
      origin: window.location.origin,
    }).catch(() => {});
  }

  // ── Strategy 1: URL hash (v14–16) ────────────────────────────────────────
  function checkHash() {
    try {
      const p = new URLSearchParams(window.location.hash.slice(1));
      const model = p.get('model');
      const vid = parseInt(p.get('view_id'), 10);   // some actions expose it
      if (model) send(model, Number.isInteger(vid) ? vid : null);
    } catch { /* ignore */ }
  }

  checkHash();
  window.addEventListener('hashchange', () => { checkHash(); ensureViewObserver(); scheduleViewTypeCheck(); });

  // ── Strategy 2: relay from rpc_interceptor.js (v17–19) ────────────────────
  window.addEventListener('odoo-field-inspector:rpc', (e) => {
    const d = e?.detail;
    ensureViewObserver();
    if (d?.model) send(d.model, d.viewId);
  });

  // ── RPC monitor relay → panel (metadata only) ─────────────────────────────
  window.addEventListener('odoo-field-inspector:rpc-call', (e) => {
    const d = e?.detail;
    ensureViewObserver();
    if (!d || typeof d.method !== 'string' || !MODEL_RE.test(d.model || '')) return;
    chrome.runtime.sendMessage({
      type: 'ODOO_RPC_CALL',
      model: d.model,
      method: d.method,
      dur: Number.isFinite(d.dur) ? d.dur : null,
      recs: Number.isInteger(d.recs) ? d.recs : null,
      status: d.status === 'error' ? 'error' : 'ok',
      kind: d.kind === 'button' ? 'button' : 'rpc',
      origin: window.location.origin,
    }).catch(() => {});
  });

  // ── Messages from the panel ───────────────────────────────────────────────
  // Only our own extension can message a content script (external messaging is
  // not enabled), and we still validate everything — defence in depth.
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    // C. record/pause → MAIN world
    if (msg?.type === 'ODOO_RPC_CONTROL') {
      try {
        window.dispatchEvent(new CustomEvent('odoo-xray:rpc-control', {
          detail: { recording: msg.recording !== false },
        }));
      } catch { /* ignore */ }
      sendResponse({ ok: true });
      return;                                          // sync response
    }

    // D. which view type is on screen right now (Views tab)
    if (msg?.type === 'ODOO_ACTIVE_VIEW') {
      if (msg.origin && msg.origin !== window.location.origin) {
        sendResponse({ ok: false, error: 'origin rejected' });
      } else {
        sendResponse({ ok: true, viewType: activeViewType() });
      }
      return;                                          // sync response
    }

    // E. JS module trace (Trace tab): ask the MAIN world to read odoo.loader
    if (msg?.type === 'ODOO_TRACE_COLLECT') {
      if (msg.origin && msg.origin !== window.location.origin) {
        sendResponse({ ok: false, error: 'origin rejected' });
        return;                                        // sync
      }
      const nonce = 'x' + Math.random().toString(36).slice(2);
      let done = false;
      const finish = (payload) => {
        if (done) return;
        done = true;
        window.removeEventListener('odoo-xray:trace-data', onData);
        sendResponse(payload);
      };
      const onData = (ev) => {
        const d = ev && ev.detail;
        if (!d || d.nonce !== nonce) return;           // not our reply
        finish({ ok: true, trace: d.trace || null });
      };
      window.addEventListener('odoo-xray:trace-data', onData);
      try {
        window.dispatchEvent(new CustomEvent('odoo-xray:trace-collect', { detail: { nonce } }));
      } catch {
        finish({ ok: false, error: 'could not reach the page' });
        return true;
      }
      setTimeout(() => finish({ ok: false, error: 'no response from the page (is it a loaded Odoo tab?)' }), 1500);
      return true;                                     // async response
    }

    if (msg?.type !== 'ODOO_RPC') return;              // not ours — let others handle

    const path = typeof msg.path === 'string' ? msg.path : '';

    if (msg.origin !== window.location.origin) {
      sendResponse({ ok: false, error: 'origin rejected' });
      return;
    }
    if (!ALLOWED_PATHS.has(path)) {
      sendResponse({ ok: false, error: `path not allowed: ${path}` });
      return;
    }
    if (path === '/web/dataset/call_kw') {
      const method = msg.body?.params?.method;
      if (typeof method !== 'string' || !READ_METHODS.has(method)) {
        sendResponse({ ok: false, error: `method not allowed (read-only): ${method}` });
        return;
      }
    }

    fetch(window.location.origin + path, {
      method: 'POST',
      credentials: 'include',                          // first-party session cookie
      headers: { 'Content-Type': 'application/json', 'X-Odoo-Xray': '1' },
      body: JSON.stringify(msg.body || {}),
    })
      .then(async (res) => {
        if (!res.ok) return sendResponse({ ok: false, error: `HTTP ${res.status} ${res.statusText}` });
        let data;
        try {
          data = await res.json();
        } catch {
          // Odoo answers JSON on these routes; HTML here means a login/redirect page.
          return sendResponse({ ok: false, error: 'not an Odoo endpoint, or you are logged out' });
        }
        sendResponse({ ok: true, data });
      })
      .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));

    return true;                                        // keep the channel open (async)
  });
}
