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
  // WEAK: real signals for the current screen that ALSO fire in the background, so
  // they announce only for non-NOISE models (see shouldAnnounce + NOISE_MODEL).
  //   read / write / create / onchange — needed on older versions.
  //   web_search_read — the list/kanban record fetch. When an action's views are
  //     already cached the webclient does NOT re-issue get_views on navigation, so
  //     for a kanban/list this is the ONLY signal that the model changed (a form
  //     navigation still fires web_read, which is STRONG). Without it the panel
  //     stuck on the previous screen's model — e.g. ir.ui.view opened via the
  //     debug "View" button, then never updating when you returned to a product
  //     kanban.
  //   web_read_group / read_group — the same, for grouped kanban/list and
  //     pivot/graph, which load via grouping instead of web_search_read.
  // Plain search_read / name_search stay excluded: m2o dropdowns fire them on
  // every keystroke and would flip the detected model constantly.
  const WEAK = new Set(['read', 'write', 'create', 'onchange',
    'web_search_read', 'web_read_group', 'read_group']);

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

  // ── JS module trace (Trace tab) ───────────────────────────────────────────
  // Read-only snapshot of Odoo's module loader (module_loader.js defines a
  // `ModuleLoader` on window.odoo.loader with these fields, stable v17–19):
  //   factories : Map<name, {fn, deps}>   every module that was *defined*
  //   modules   : Map<name, value>        modules that *started*, in start order
  //   failed    : Set<name>               modules whose factory threw
  //   jobs      : Set<name>               defined but not yet started (stuck)
  // The start order of `modules` is the JS load order — core first, form/pos last.
  // v14–16 predate module_loader.js: the AMD loader (web/static/src/js/boot.js)
  // sets no window.odoo.loader and keeps a *plain-object* registry on
  // odoo.__DEBUG__ — handled by readLegacyDebugTrace() below.
  // Purely observational: we never call define, never mutate the loader.
  const EVENT_TRACE_REQ = 'odoo-xray:trace-collect';
  const EVENT_TRACE_RES = 'odoo-xray:trace-data';

  function readModuleTrace() {
    const out = { ok: false, shape: null, order: [], modules: [], stats: {} };
    try {
      const loader = window.odoo && window.odoo.loader;
      if (!loader || !(loader.factories instanceof Map)) {
        // No v17+ ModuleLoader → try the pre-17 (v14–16) __DEBUG__ AMD loader.
        return readLegacyDebugTrace(out);
      }
      const factories = loader.factories;
      const started = loader.modules instanceof Map ? loader.modules : new Map();
      const failed  = loader.failed  instanceof Set ? loader.failed  : new Set();
      const jobs    = loader.jobs    instanceof Set ? loader.jobs    : new Set();

      // reverse edges (how many modules import each) + deps that were never defined
      const dependents = new Map();
      const missing = new Set();
      for (const [, def] of factories) {
        const deps = (def && def.deps) || [];
        for (const d of deps) {
          dependents.set(d, (dependents.get(d) || 0) + 1);
          if (!factories.has(d)) missing.add(d);
        }
      }

      out.ok = true;
      out.shape = 'module-loader';
      out.order = [...started.keys()];                 // JS load order

      let i = 0;
      const startIndex = new Map(out.order.map((n) => [n, i++]));
      for (const [name, def] of factories) {
        const deps = (def && def.deps) || [];
        out.modules.push({
          name,
          deps,
          dependents: dependents.get(name) || 0,
          started: started.has(name),
          failed: failed.has(name),
          pending: jobs.has(name),
          order: startIndex.has(name) ? startIndex.get(name) : null,
        });
      }
      out.stats = {
        total: factories.size,
        started: started.size,
        failed: failed.size,
        pending: jobs.size,
        missing: [...missing],
      };
    } catch (e) {
      out.reason = String((e && e.message) || e);
    }
    return out;
  }

  // Pre-17 (v14–16) AMD loader — web/static/src/js/boot.js. No window.odoo.loader;
  // the registry is plain objects on odoo.__DEBUG__ (+ odoo.remainingJobs), not
  // Map/Set. We only READ fields here — never call the __DEBUG__ helper fns
  // (getFailedJobs, getDependencies, …), to stay purely observational.
  //   factories : {name: fn}      obj  — every module *defined* (kept forever)
  //   services  : {name: value}   obj  — modules that *started* (≈ load order)
  //   remainingJobs: [{name,deps}] arr — defined but not yet started (stuck)
  //   __DEBUG__.jsModules: {missing[], failed[], unloaded[], cycle}  — a
  //     post-boot snapshot (name arrays), populated only after didLogInfo
  //     resolves; absent mid-boot, so failed/missing degrade to empty then.
  // Deps do NOT survive per-module: boot.js discards a job on start, so only
  // still-pending jobs carry .deps. The dependents graph is therefore
  // unavailable for loaded modules on this loader and reported as 0.
  function readLegacyDebugTrace(out) {
    try {
      const odoo = window.odoo;
      const dbg = odoo && odoo.__DEBUG__;
      const factories = dbg && dbg.factories;
      if (!factories || typeof factories !== 'object') {
        out.reason = 'no module loader on this page (Odoo not booted, or unsupported version)';
        return out;
      }
      const services = (dbg.services && typeof dbg.services === 'object') ? dbg.services : {};
      const pendingJobs = Array.isArray(odoo.remainingJobs) ? odoo.remainingJobs : [];
      const jm = (dbg.jsModules && typeof dbg.jsModules === 'object') ? dbg.jsModules : {};

      const asNames = (a) => (Array.isArray(a) ? a : [])
        .map((x) => (typeof x === 'string' ? x : (x && x.name) || String(x)));

      const defined = Object.keys(factories);
      const order   = Object.keys(services);             // insertion ≈ load order
      const started = new Set(order);
      const pending = new Set(pendingJobs.map((j) => j && j.name).filter(Boolean));
      const failed  = new Set(asNames(jm.failed));
      const missing = asNames(jm.missing);

      // deps only for still-pending jobs (see note above)
      const depsByName = new Map();
      for (const j of pendingJobs) {
        if (j && j.name && Array.isArray(j.deps)) depsByName.set(j.name, j.deps);
      }

      out.ok = true;
      out.shape = 'debug-legacy';
      out.order = order;

      let i = 0;
      const startIndex = new Map(order.map((n) => [n, i++]));
      for (const name of defined) {
        out.modules.push({
          name,
          deps: depsByName.get(name) || [],
          dependents: 0,                                 // graph not retained pre-17
          started: started.has(name),
          failed: failed.has(name),
          pending: pending.has(name),
          order: startIndex.has(name) ? startIndex.get(name) : null,
        });
      }
      out.stats = {
        total: defined.length,
        started: started.size,
        failed: failed.size,
        pending: pending.size,
        missing,
      };
    } catch (e) {
      out.reason = String((e && e.message) || e);
    }
    return out;
  }

  window.addEventListener(EVENT_TRACE_REQ, (e) => {
    let nonce = null;
    try { nonce = e && e.detail && e.detail.nonce; } catch { /* ignore */ }
    const trace = readModuleTrace();
    try {
      window.dispatchEvent(new CustomEvent(EVENT_TRACE_RES, { detail: { nonce, trace } }));
    } catch { /* ignore */ }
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
