/**
 * Odoo X-Ray — rpc_interceptor.js   (MAIN world)
 *
 * Why MAIN world: Odoo's webclient bundle calls the PAGE's window.fetch. A normal
 * (isolated-world) content script patches a different fetch and would intercept
 * nothing. chrome.* is unreachable here, so results are handed to content_script.js
 * via CustomEvent.
 *
 * Two jobs:
 *   1. Model + form-view detection            → 'odoo-field-inspector:rpc'
 *   2. RPC monitor (metadata only, never
 *      record values; responses are cloned,
 *      never consumed)                        → 'odoo-field-inspector:rpc-call'
 *
 * 2.4 changes
 *   • IDEMPOTENT. Re-injection (panel "Enable" pressed twice, or a race with the
 *     persisted registration) used to wrap fetch twice and emit every call twice,
 *     which inflated the N+1 detector past its ≥5 threshold on 3 real calls.
 *   • Duration is captured at HEADERS-RECEIVED, not after our own JSON.parse, so
 *     the monitor reports server time instead of server time + X-Ray overhead.
 *   • Large response bodies are NOT parsed. Cloning + parsing a multi-MB POS
 *     load_data on the page you are profiling distorts the thing being measured.
 *   • Model detection separates STRONG signals (view methods, web_read, web_save)
 *     from WEAK ones (bare read/write/create/onchange, needed for v14–16). Weak
 *     signals from infrastructure models no longer re-point the whole panel.
 *   • call_button is intercepted: button-triggered server calls were invisible.
 *   • Pause is honoured here, not just in the panel, so a paused monitor costs
 *     the page nothing.
 */
(function () {
  'use strict';

  // ── Idempotence ──────────────────────────────────────────────────────────
  // Must come first: everything below mutates page globals.
  if (window.__odooXrayRpcPatched) return;
  window.__odooXrayRpcPatched = true;

  const EVENT_MODEL   = 'odoo-field-inspector:rpc';
  const EVENT_CALL    = 'odoo-field-inspector:rpc-call';
  const EVENT_CONTROL = 'odoo-xray:rpc-control';

  // Methods that identify the model the user is actually looking at.
  // STRONG: the webclient only calls these for the screen in front of you.
  //   v14–16 → load_views / fields_view_get / read
  //   v17+   → get_views / web_read / web_save
  const VIEW_METHODS = new Set(['get_views', 'load_views', 'get_view', 'fields_view_get']);
  const STRONG = new Set([...VIEW_METHODS, 'web_read', 'web_save']);
  // WEAK: real signals on older versions, but also fired constantly in the
  // background. search_read / name_search stay excluded entirely — m2o dropdowns
  // fire them nonstop and would flip the detected model on every keystroke.
  const WEAK = new Set(['read', 'write', 'create', 'onchange']);

  // Background chatter. Applied to WEAK signals only: a get_views on ir.ui.view
  // means the user navigated to Technical › Views and wants to inspect it; a bare
  // read on ir.ui.view is the webclient loading itself.
  const NOISE_MODEL =
    /^(?:ir\.|bus\.|web_tour\.|web_editor\.|mail\.(?:message|thread|activity|followers|notification)|res\.(?:users|company|lang|currency)$)/;

  const MODEL_RE = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;

  // Only parse bodies up to this size. Above it we still time and count the call,
  // we just report recs = null instead of stalling the page to count them.
  const MAX_PARSE_BYTES = 256 * 1024;

  let recording = true;
  window.addEventListener(EVENT_CONTROL, (e) => {
    try { recording = e?.detail?.recording !== false; } catch { /* ignore */ }
  });

  // SECURITY: injected into every granted page (Odoo can live anywhere), so the
  // match must be strict — same origin AND an exact path, so a cross-origin URL
  // like https://evil.tld/track?u=/web/dataset/call_kw is ignored.
  function isOdooRPC(url) {
    try {
      const u = new URL(url, window.location.href);
      if (u.origin !== window.location.origin) return false;
      const p = u.pathname;
      return p === '/web/dataset/call_kw'
          || p.startsWith('/web/dataset/call_kw/')
          || p === '/web/dataset/call'
          || p === '/web/dataset/call_button';
    } catch { return false; }
  }

  const isButton = (url) => {
    try { return new URL(url, window.location.href).pathname === '/web/dataset/call_button'; }
    catch { return false; }
  };

  // X-Ray's side panel proxies its own reads through the page (content_script.js),
  // tagged with this header. Skip them: they must not appear in the RPC monitor or
  // re-point the detected model. Header travels only on our same-origin fetch;
  // a real webclient call never carries it.
  function isSelfRequest(init) {
    try {
      const h = init && init.headers;
      if (!h) return false;
      if (typeof h.get === 'function') return !!h.get('x-odoo-xray');
      for (const k in h) if (k.toLowerCase() === 'x-odoo-xray') return true;
    } catch { /* ignore */ }
    return false;
  }

  /** {model, method} for any call_kw / call_button; null if not one. */
  function parseCall(bodyStr) {
    try {
      const p = JSON.parse(bodyStr)?.params || {};
      if (typeof p.method !== 'string') return null;
      if (typeof p.model !== 'string' || !MODEL_RE.test(p.model)) return null;
      return { model: p.model, method: p.method };
    } catch { return null; }
  }

  /** Should this call re-point the panel at call.model? */
  function shouldAnnounce(call) {
    if (!MODEL_RE.test(call.model)) return false;
    if (STRONG.has(call.method)) return true;
    if (WEAK.has(call.method)) return !NOISE_MODEL.test(call.model);
    return false;
  }

  /** form view id out of a get_views (v16+) or load_views (v14–16) result */
  function viewIdFromResult(result) {
    try {
      const form = result?.views?.form;            // v16+
      if (form && form.id) return form.id;
      const legacy = result?.fields_views?.form;   // v14–15
      if (legacy && legacy.view_id) return legacy.view_id;
      if (result && result.view_id) return result.view_id;   // fields_view_get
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
    window.dispatchEvent(new CustomEvent(EVENT_MODEL, {
      detail: { model, viewId: viewId || null },
    }));
  };

  const emitCall = (call, dur, recs, status, kind) => {
    if (!recording) return;
    window.dispatchEvent(new CustomEvent(EVENT_CALL, { detail: {
      model: call.model,
      method: call.method,
      dur: Math.max(0, Math.round(dur)),
      recs: recs == null ? null : recs,
      status,
      kind: kind || 'rpc',
    } }));
  };

  /**
   * Post-response handling.
   * `dur` is measured by the caller at headers-received — do not recompute it
   * here, or every number in the monitor includes our own parse time.
   */
  function handleResponse(call, dur, res, kind) {
    const needsBody = VIEW_METHODS.has(call.method);       // detection needs the view id
    const wantsBody = recording;                           // monitor wants recs + error flag

    if (shouldAnnounce(call) && !needsBody) announce(call.model, null);

    if (!needsBody && !wantsBody) return;

    // Don't drag a huge payload through a second parse just to count rows.
    let len = 0;
    try { len = Number(res.headers.get('content-length')) || 0; } catch { /* ignore */ }
    if (!needsBody && len > MAX_PARSE_BYTES) {
      return emitCall(call, dur, null, res.ok ? 'ok' : 'error', kind);
    }

    res.clone().json()
      .then((j) => {
        if (needsBody && shouldAnnounce(call)) {
          announce(call.model, viewIdFromResult(j?.result));
        }
        emitCall(call, dur, recCount(j?.result), j?.error ? 'error' : 'ok', kind);
      })
      .catch(() => emitCall(call, dur, null, res.ok ? 'ok' : 'error', kind));
  }

  // ── fetch ───────────────────────────────────────────────────────────────
  const _fetch = window.fetch;
  window.fetch = async function (...args) {
    let call = null, t0 = 0, kind = 'rpc';
    try {
      const [input, init] = args;
      const url = typeof input === 'string' ? input : (input?.url ?? '');
      if (isOdooRPC(url) && !isSelfRequest(init)) {
        const body = typeof init?.body === 'string' ? init.body : null;
        if (body) {
          call = parseCall(body);
          if (call && isButton(url)) kind = 'button';
        }
      }
    } catch { /* never block the page */ }

    if (call) t0 = performance.now();
    let res;
    try {
      res = await _fetch.apply(this, args);
    } catch (e) {
      if (call) emitCall(call, performance.now() - t0, null, 'error', kind);
      throw e;
    }
    if (call) {
      const dur = performance.now() - t0;         // headers received — server time
      try { handleResponse(call, dur, res, kind); } catch { /* never block */ }
    }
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
          const kind = isButton(this.__odooUrl) ? 'button' : 'rpc';
          const t0 = performance.now();
          let dur = 0;
          // readyState 2 = HEADERS_RECEIVED — the fetch path's equivalent.
          this.addEventListener('readystatechange', () => {
            if (this.readyState === 2 && !dur) dur = performance.now() - t0;
          });
          this.addEventListener('load', () => {
            if (!dur) dur = performance.now() - t0;
            const needsBody = VIEW_METHODS.has(call.method);
            let j = null;
            if (needsBody || (recording && this.responseText.length <= MAX_PARSE_BYTES)) {
              try { j = JSON.parse(this.responseText); } catch { /* ignore */ }
            }
            if (shouldAnnounce(call)) {
              announce(call.model, needsBody ? viewIdFromResult(j?.result) : null);
            }
            emitCall(call, dur, recCount(j?.result), j?.error ? 'error' : 'ok', kind);
          });
          this.addEventListener('error', () =>
            emitCall(call, dur || performance.now() - t0, null, 'error', kind));
        }
      }
    } catch { /* never block the page */ }
    return _send.apply(this, arguments);
  };
})();
