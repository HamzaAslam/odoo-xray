/**
 * Odoo X-Ray — content_script.js   (ISOLATED world)
 *
 * Two jobs, both requiring the PAGE's origin:
 *
 *  A. Model detection
 *     1. URL hash               → v14–v16 (#model=sale.order)
 *     2. rpc_interceptor relay  → v17–v19 (MAIN world patches the page's real
 *        fetch/XHR; an isolated content script cannot see it — see that file)
 *
 *  B. RPC proxy for the side panel  (NEW in 2.0.1)
 *     The panel document runs on the chrome-extension:// origin, so its own
 *     fetch() to Odoo is CROSS-ORIGIN + a third-party-cookie context. That is
 *     fine on localhost but hosted Odoo (*.odoo.com, runbot: CORP headers,
 *     3p-cookie blocking, stricter CORS) rejects it → the panel wrongly reported
 *     "This origin does not answer like an Odoo server".
 *     This script runs ON the Odoo page, so a fetch to the page's own origin is
 *     SAME-ORIGIN: no CORS, first-party session cookie, identical behaviour on
 *     localhost / runbot / saas. The panel now routes every RPC through here.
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
  window.addEventListener('hashchange', checkHash);

  // ── Strategy 2: relay from rpc_interceptor.js (v17–19) ────────────────────
  window.addEventListener('odoo-field-inspector:rpc', (e) => {
    const d = e?.detail;
    if (d?.model) send(d.model, d.viewId);
  });

  // ── RPC monitor relay → panel (metadata only) ─────────────────────────────
  window.addEventListener('odoo-field-inspector:rpc-call', (e) => {
    const d = e?.detail;
    if (!d || typeof d.method !== 'string' || !MODEL_RE.test(d.model || '')) return;
    chrome.runtime.sendMessage({
      type: 'ODOO_RPC_CALL',
      model: d.model, method: d.method,
      dur: Number.isFinite(d.dur) ? d.dur : null,
      recs: Number.isInteger(d.recs) ? d.recs : null,
      status: d.status === 'error' ? 'error' : 'ok',
      origin: window.location.origin,
    }).catch(() => {});
  });

  // ── RPC proxy for the panel ───────────────────────────────────────────────
  // Runs SAME-ORIGIN on the Odoo page. Only our own extension can message a
  // content script (external messaging is not enabled), and we still refuse
  // anything that is not a same-origin POST under /web/ — defence in depth.
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'ODOO_RPC') return;             // not ours — let others handle

    const path = typeof msg.path === 'string' ? msg.path : '';
    if (msg.origin !== window.location.origin || !path.startsWith('/web/')) {
      sendResponse({ ok: false, error: 'origin/path rejected' });
      return;                                          // sync response
    }

    fetch(window.location.origin + path, {
      method: 'POST',
      credentials: 'include',                          // first-party session cookie
      headers: { 'Content-Type': 'application/json' },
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
