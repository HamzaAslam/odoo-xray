/**
 * Odoo X-Ray — rpc_interceptor.js   (MAIN world)
 *
 * Why MAIN world: Odoo's webclient bundle calls the PAGE's window.fetch. A normal
 * (isolated-world) content script patches a different fetch and would intercept
 * nothing. chrome.* is unreachable here, so results are handed to content_script.js
 * via CustomEvent.
 *
 * Two jobs:
 *   1. Model + form-view detection (unchanged) — event 'odoo-field-inspector:rpc'.
 *   2. RPC monitor (2.3): time EVERY /web/dataset/call_kw and emit lightweight
 *      metadata (model.method, duration, record count, status) as
 *      'odoo-field-inspector:rpc-call'. Metadata only — never record values.
 *      Responses are cloned (never consumed).
 */
(function () {
  'use strict';

  const EVENT_MODEL = 'odoo-field-inspector:rpc';
  const EVENT_CALL  = 'odoo-field-inspector:rpc-call';

  // Model-detection triggers. search_read/name_search are excluded on purpose:
  // M2O dropdowns fire them constantly and would flip the detected model.
  const WATCHED = new Set([
    'load_views', 'get_views', 'get_view',
    'web_read', 'read', 'write', 'create', 'onchange',
  ]);
  const VIEW_METHODS = new Set(['get_views', 'load_views']);
  const MODEL_RE = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;

  // SECURITY: injected into every page (Odoo can live anywhere), so the match
  // must be strict — require same origin AND an exact path prefix, so a
  // cross-origin URL like https://evil.tld/track?u=/web/dataset/call_kw is ignored.
  function isOdooRPC(url) {
    try {
      const u = new URL(url, window.location.href);
      if (u.origin !== window.location.origin) return false;
      return u.pathname === '/web/dataset/call_kw'
          || u.pathname.startsWith('/web/dataset/call_kw/')
          || u.pathname === '/web/dataset/call';
    } catch { return false; }
  }

  /** {model, method} for ANY call_kw (used by the monitor); null if not one. */
  function parseCall(bodyStr) {
    try {
      const p = JSON.parse(bodyStr)?.params || {};
      if (typeof p.method !== 'string') return null;
      if (typeof p.model !== 'string' || !MODEL_RE.test(p.model)) return null;
      return { model: p.model, method: p.method };
    } catch { return null; }
  }

  /** form view id out of a get_views (v17+) or load_views (v14–16) result */
  function viewIdFromResult(result) {
    try {
      const form = result?.views?.form;            // v17+
      if (form && form.id) return form.id;
      const legacy = result?.fields_views?.form;   // v14–16
      if (legacy && legacy.view_id) return legacy.view_id;
    } catch { /* ignore */ }
    return null;
  }

  /** best-effort "records returned" count from an RPC result */
  function recCount(r) {
    if (Array.isArray(r)) return r.length;
    if (r && typeof r === 'object') {
      if (Array.isArray(r.records)) return r.records.length;
      if (typeof r.length === 'number') return r.length;
    }
    return null;
  }

  const announce = (model, viewId) => {
    if (!model) return;
    window.dispatchEvent(new CustomEvent(EVENT_MODEL, { detail: { model, viewId: viewId || null } }));
  };

  const emitCall = (call, dur, recs, status) => {
    window.dispatchEvent(new CustomEvent(EVENT_CALL, { detail: {
      model: call.model, method: call.method,
      dur: Math.max(0, Math.round(dur)),
      recs: recs == null ? null : recs,
      status,
    } }));
  };

  /** shared post-response handling: detection view-id + monitor emit (one clone) */
  function handleResponse(call, t0, res) {
    if (WATCHED.has(call.method) && MODEL_RE.test(call.model) && !VIEW_METHODS.has(call.method)) {
      announce(call.model, null);                  // cheap: from request alone
    }
    res.clone().json()
      .then((j) => {
        if (VIEW_METHODS.has(call.method) && MODEL_RE.test(call.model)) {
          announce(call.model, viewIdFromResult(j?.result));
        }
        emitCall(call, performance.now() - t0, recCount(j?.result), j?.error ? 'error' : 'ok');
      })
      .catch(() => emitCall(call, performance.now() - t0, null, 'ok'));
  }

  // ── fetch ───────────────────────────────────────────────────────────────
  const _fetch = window.fetch;
  window.fetch = async function (...args) {
    let call = null, t0 = 0;
    try {
      const [input, init] = args;
      const url = typeof input === 'string' ? input : (input?.url ?? '');
      if (isOdooRPC(url)) {
        const body = typeof init?.body === 'string' ? init.body : null;
        if (body) call = parseCall(body);
      }
    } catch { /* never block the page */ }

    if (call) t0 = performance.now();
    let res;
    try {
      res = await _fetch.apply(this, args);
    } catch (e) {
      if (call) emitCall(call, performance.now() - t0, null, 'error');
      throw e;
    }
    if (call) handleResponse(call, t0, res);
    return res;
  };

  // ── XMLHttpRequest (older webclients / some addons) ──────────────────────
  const _open = XMLHttpRequest.prototype.open;
  const _send = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__odooUrl = url || '';
    return _open.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function (body) {
    try {
      if (isOdooRPC(this.__odooUrl) && typeof body === 'string') {
        const call = parseCall(body);
        if (call) {
          const t0 = performance.now();
          this.addEventListener('load', () => {
            let j = null;
            try { j = JSON.parse(this.responseText); } catch { /* ignore */ }
            if (WATCHED.has(call.method) && MODEL_RE.test(call.model)) {
              announce(call.model, VIEW_METHODS.has(call.method) ? viewIdFromResult(j?.result) : null);
            }
            emitCall(call, performance.now() - t0, recCount(j?.result), j?.error ? 'error' : 'ok');
          });
          this.addEventListener('error', () => emitCall(call, performance.now() - t0, null, 'error'));
        }
      }
    } catch { /* never block the page */ }
    return _send.apply(this, arguments);
  };
})();
