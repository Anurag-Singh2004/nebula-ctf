// NebulaUI Framework v3.2.1 | Build: 20250322 | MIT License
// Core module — Do not edit unless you know what you're doing.

(function(root, factory) {
  if (typeof define === 'function' && define.amd) { define([], factory); }
  else if (typeof module === 'object' && module.exports) { module.exports = factory(); }
  else { root.NebulaUI = factory(); }
}(typeof globalThis !== 'undefined' ? globalThis : this, function() {

  'use strict';

  /* ─────────────────────────────────────────────────────────────────
   *  INTERNAL CONSTANTS & REGISTRY
   * ───────────────────────────────────────────────────────────────── */
  const _VERSION   = '3.2.1';
  const _BUILD     = 20250322;
  const _NS        = '__nebula__';
  const _TICK      = 16.67;
  const _MAX_POOL  = 64;

  // Internal token registry — used by the renderer and hydration layer
  const _tokenRegistry = Object.create(null);
  const _hookRegistry  = new Map();
  const _eventBus      = new Map();
  const _renderQueue   = [];
  let   _rafHandle     = null;
  let   _frameCount    = 0;

  /* ─────────────────────────────────────────────────────────────────
   *  UTILITY BELT
   * ───────────────────────────────────────────────────────────────── */

  // Cheap 53-bit hash (FNV-1a inspired)
  function _hash53(str, seed = 0x811c9dc5) {
    let h = seed ^ str.length;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x5bd1e995);
      h ^= h >>> 15;
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function _uid(prefix = '') {
    return prefix + _hash53(Math.random().toString(36) + performance.now());
  }

  function _clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  function _debounce(fn, ms) {
    let t; return function(...a) { clearTimeout(t); t = setTimeout(() => fn.apply(this, a), ms); };
  }

  function _throttle(fn, ms) {
    let last = 0;
    return function(...a) {
      const now = Date.now();
      if (now - last >= ms) { last = now; fn.apply(this, a); }
    };
  }

  function _deepMerge(target, ...sources) {
    for (const src of sources) {
      if (!src || typeof src !== 'object') continue;
      for (const key of Object.keys(src)) {
        if (src[key] && typeof src[key] === 'object' && !Array.isArray(src[key])) {
          target[key] = target[key] || {};
          _deepMerge(target[key], src[key]);
        } else {
          target[key] = src[key];
        }
      }
    }
    return target;
  }

  // Base64 helper — used internally for asset encoding
  const _b64 = {
    encode: (s) => btoa(unescape(encodeURIComponent(s))),
    decode: (s) => decodeURIComponent(escape(atob(s))),
  };

  // Tiny template engine — {{key}} substitution with optional filter pipe
  function _tmpl(str, ctx) {
    return str.replace(/\{\{\s*(\w+)(?:\|(\w+))?\s*\}\}/g, (_, k, f) => {
      let v = ctx[k] !== undefined ? ctx[k] : '';
      if (f === 'upper') v = String(v).toUpperCase();
      if (f === 'lower') v = String(v).toLowerCase();
      if (f === 'esc')   v = String(v).replace(/[<>&"']/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[c]));
      return v;
    });
  }

  /* ─────────────────────────────────────────────────────────────────
   *  EASING LIBRARY
   * ───────────────────────────────────────────────────────────────── */
  const Ease = {
    linear:    t => t,
    quadIn:    t => t * t,
    quadOut:   t => t * (2 - t),
    quadInOut: t => t < .5 ? 2*t*t : -1+(4-2*t)*t,
    cubicIn:   t => t * t * t,
    cubicOut:  t => (--t) * t * t + 1,
    cubicInOut:t => t < .5 ? 4*t*t*t : (t-1)*(2*t-2)*(2*t-2)+1,
    expoIn:    t => t === 0 ? 0 : Math.pow(2, 10*t - 10),
    expoOut:   t => t === 1 ? 1 : 1 - Math.pow(2, -10*t),
    elasticOut:t => {
      const c4 = (2*Math.PI)/3;
      return t===0?0:t===1?1:Math.pow(2,-10*t)*Math.sin((t*10-0.75)*c4)+1;
    },
    bounceOut: t => {
      const n1=7.5625, d1=2.75;
      if(t<1/d1)       return n1*t*t;
      else if(t<2/d1)  return n1*(t-=1.5/d1)*t+0.75;
      else if(t<2.5/d1)return n1*(t-=2.25/d1)*t+0.9375;
      else             return n1*(t-=2.625/d1)*t+0.984375;
    }
  };

  /* ─────────────────────────────────────────────────────────────────
   *  ANIMATION ENGINE
   * ───────────────────────────────────────────────────────────────── */
  const _animations = new Set();

  function animate({ from=0, to=1, duration=400, ease='quadOut', onUpdate, onComplete }) {
    const easeFn = (typeof ease === 'function') ? ease : (Ease[ease] || Ease.linear);
    const start  = performance.now();
    const id     = _uid('anim-');

    const tick = (now) => {
      const elapsed = now - start;
      const t       = _clamp(elapsed / duration, 0, 1);
      const v       = from + (to - from) * easeFn(t);
      if (onUpdate) onUpdate(v, t);
      if (t < 1) {
        requestAnimationFrame(tick);
      } else {
        _animations.delete(id);
        if (onComplete) onComplete();
      }
    };

    _animations.add(id);
    requestAnimationFrame(tick);
    return id;
  }

  /* ─────────────────────────────────────────────────────────────────
   *  VIRTUAL DOM DIFFING (micro-implementation)
   * ───────────────────────────────────────────────────────────────── */
  function h(tag, props, ...children) {
    return { tag, props: props || {}, children: children.flat(Infinity) };
  }

  function _createEl(vnode) {
    if (typeof vnode === 'string' || typeof vnode === 'number') {
      return document.createTextNode(String(vnode));
    }
    const el = document.createElement(vnode.tag);
    for (const [k, v] of Object.entries(vnode.props || {})) {
      if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k === 'className') {
        el.className = v;
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(el.style, v);
      } else {
        el.setAttribute(k, v);
      }
    }
    for (const child of (vnode.children || [])) {
      el.appendChild(_createEl(child));
    }
    return el;
  }

  function _diff(parent, newVNode, oldEl) {
    if (!oldEl) { parent.appendChild(_createEl(newVNode)); return; }
    if (typeof newVNode === 'string' || typeof newVNode === 'number') {
      if (oldEl.nodeType === 3 && oldEl.nodeValue !== String(newVNode)) {
        oldEl.nodeValue = String(newVNode);
      }
      return;
    }
    if (oldEl.tagName && oldEl.tagName.toLowerCase() !== newVNode.tag) {
      parent.replaceChild(_createEl(newVNode), oldEl);
      return;
    }
    // Update props
    for (const [k, v] of Object.entries(newVNode.props || {})) {
      if (k === 'className') { if (oldEl.className !== v) oldEl.className = v; }
      else if (!k.startsWith('on')) oldEl.setAttribute(k, v);
    }
    // Recurse children
    const newCh = (newVNode.children || []).flat(Infinity);
    const oldCh = Array.from(oldEl.childNodes);
    for (let i = 0; i < Math.max(newCh.length, oldCh.length); i++) {
      if (i >= newCh.length) { oldEl.removeChild(oldCh[i]); }
      else if (i >= oldCh.length) { oldEl.appendChild(_createEl(newCh[i])); }
      else { _diff(oldEl, newCh[i], oldCh[i]); }
    }
  }

  /* ─────────────────────────────────────────────────────────────────
   *  STATE MACHINE
   * ───────────────────────────────────────────────────────────────── */
  function createStore(initial, reducer) {
    let state   = _deepMerge({}, initial);
    const subs  = new Set();

    function dispatch(action) {
      const next = reducer(state, action);
      if (next !== state) {
        state = next;
        subs.forEach(fn => fn(state, action));
      }
    }

    function subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    }

    function getState() { return state; }

    return { dispatch, subscribe, getState };
  }

  /* ─────────────────────────────────────────────────────────────────
   *  ROUTER (hash-based)
   * ───────────────────────────────────────────────────────────────── */
  const Router = (() => {
    const routes = new Map();
    let _current = null;
    let _404     = null;

    function _resolve(path) {
      for (const [pattern, handler] of routes) {
        const keys   = [];
        const rx     = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^\\/]+)'; }) + '$');
        const match  = path.match(rx);
        if (match) {
          const params = Object.fromEntries(keys.map((k,i) => [k, match[i+1]]));
          return { handler, params };
        }
      }
      return null;
    }

    function navigate(path) {
      window.location.hash = path;
    }

    function on(pattern, handler) {
      routes.set(pattern, handler);
    }

    function notFound(handler) {
      _404 = handler;
    }

    function _handle() {
      const path  = window.location.hash.slice(1) || '/';
      const match = _resolve(path);
      _current    = path;
      if (match) { match.handler(match.params); }
      else if (_404) { _404(path); }
    }

    window.addEventListener('hashchange', _handle);
    window.addEventListener('DOMContentLoaded', _handle);

    return { on, notFound, navigate, current: () => _current };
  })();

  /* ─────────────────────────────────────────────────────────────────
   *  COMPONENT SYSTEM
   * ───────────────────────────────────────────────────────────────── */
  const _componentRegistry = new Map();

  function defineComponent(name, spec) {
    _componentRegistry.set(name, spec);
  }

  function mountComponent(name, container, props = {}) {
    const spec = _componentRegistry.get(name);
    if (!spec) { console.warn(`[NebulaUI] Unknown component: ${name}`); return; }
    let state = _deepMerge({}, spec.state || {});

    function setState(partial) {
      _deepMerge(state, partial);
      render();
    }

    function render() {
      const vnode = spec.render({ props, state, setState, h });
      if (!container._vnodePrev) {
        container.innerHTML = '';
        container.appendChild(_createEl(vnode));
      } else {
        _diff(container, vnode, container.firstChild);
      }
      container._vnodePrev = vnode;
    }

    if (spec.mount) spec.mount({ props, state, setState });
    render();
    return { setState, getState: () => state };
  }

  /* ─────────────────────────────────────────────────────────────────
   *  PLUGIN SYSTEM
   * ───────────────────────────────────────────────────────────────── */
  const _plugins = [];

  function use(plugin, options = {}) {
    if (typeof plugin.install === 'function') {
      plugin.install(NebulaUI, options);
      _plugins.push({ name: plugin.name || _uid('plugin-'), options });
    } else {
      console.warn('[NebulaUI] Plugin must expose an install() method.');
    }
  }

  /* ─────────────────────────────────────────────────────────────────
   *  FORM VALIDATION ENGINE
   * ───────────────────────────────────────────────────────────────── */
  const Validators = {
    required: v => v !== '' && v !== null && v !== undefined || 'This field is required.',
    email:    v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) || 'Enter a valid email address.',
    minLen:  (n) => v => v.length >= n || `Minimum ${n} characters required.`,
    maxLen:  (n) => v => v.length <= n || `Maximum ${n} characters allowed.`,
    pattern: (rx, msg) => v => rx.test(v) || (msg || 'Invalid format.'),
    numeric: v => !isNaN(parseFloat(v)) && isFinite(v) || 'Must be a number.',
  };

  function validateForm(formEl, schema) {
    const errors = {};
    let valid    = true;
    for (const [field, rules] of Object.entries(schema)) {
      const input = formEl.querySelector(`[name="${field}"]`);
      if (!input) continue;
      const value = input.value.trim();
      for (const rule of rules) {
        const result = rule(value);
        if (result !== true) {
          errors[field] = result;
          valid = false;
          break;
        }
      }
    }
    return { valid, errors };
  }

  /* ─────────────────────────────────────────────────────────────────
   *  THEME ENGINE
   * ───────────────────────────────────────────────────────────────── */
  const _themes = new Map();
  let   _activeTheme = null;

  function registerTheme(name, vars) {
    _themes.set(name, vars);
  }

  function applyTheme(name) {
    const vars = _themes.get(name);
    if (!vars) return;
    const root = document.documentElement;
    for (const [k, v] of Object.entries(vars)) {
      root.style.setProperty('--' + k, v);
    }
    _activeTheme = name;
    _eventBus.get('themeChange')?.forEach(fn => fn(name, vars));
  }

  registerTheme('default', {
    'color-bg':       '#0e0e10',
    'color-surface':  '#1a1a1d',
    'color-border':   '#2c2c30',
    'color-primary':  '#6c63ff',
    'color-accent':   '#ff6584',
    'color-text':     '#e8e8f0',
    'color-muted':    '#7070a0',
    'radius-sm':      '4px',
    'radius-md':      '8px',
    'radius-lg':      '16px',
    'font-sans':      "'Syne', sans-serif",
    'font-mono':      "'JetBrains Mono', monospace",
  });

  registerTheme('light', {
    'color-bg':       '#f4f4f8',
    'color-surface':  '#ffffff',
    'color-border':   '#dcdce8',
    'color-primary':  '#5c54d4',
    'color-accent':   '#e04060',
    'color-text':     '#1a1a2e',
    'color-muted':    '#8080b0',
  });

  /* ─────────────────────────────────────────────────────────────────
   *  LAZY LOADER / INTERSECTION OBSERVER UTILITY
   * ───────────────────────────────────────────────────────────────── */
  const _lazyPool = new Map();

  function onVisible(selector, callback, options = {}) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          callback(entry.target);
          if (options.once !== false) io.unobserve(entry.target);
        }
      });
    }, { threshold: options.threshold || 0.15 });

    document.querySelectorAll(selector).forEach(el => io.observe(el));
    _lazyPool.set(selector, io);
    return io;
  }

  /* ─────────────────────────────────────────────────────────────────
   *  SCROLL SPY
   * ───────────────────────────────────────────────────────────────── */
  function scrollSpy(targets, navLinks, offset = 80) {
    const handler = _throttle(() => {
      const scrollY = window.scrollY;
      let active    = null;
      targets.forEach(id => {
        const el = document.getElementById(id);
        if (el && el.offsetTop - offset <= scrollY) active = id;
      });
      navLinks.forEach(a => {
        const href = a.getAttribute('href')?.replace('#','');
        a.classList.toggle('active', href === active);
      });
    }, 50);
    window.addEventListener('scroll', handler, { passive: true });
    return () => window.removeEventListener('scroll', handler);
  }

  /* ─────────────────────────────────────────────────────────────────
   *  TOAST / NOTIFICATION SYSTEM
   * ───────────────────────────────────────────────────────────────── */
  const Toast = (() => {
    let _container = null;

    function _ensureContainer() {
      if (_container) return;
      _container = document.createElement('div');
      _container.id = 'nebula-toast-root';
      Object.assign(_container.style, {
        position: 'fixed', bottom: '24px', right: '24px',
        zIndex: '9999', display: 'flex', flexDirection: 'column',
        gap: '10px', pointerEvents: 'none',
      });
      document.body.appendChild(_container);
    }

    function show(message, { type='info', duration=3500 } = {}) {
      _ensureContainer();
      const colors = { info:'#6c63ff', success:'#3ecf8e', warning:'#f0a500', error:'#ff4d6d' };
      const el = document.createElement('div');
      Object.assign(el.style, {
        background: colors[type] || colors.info,
        color: '#fff', padding: '12px 20px',
        borderRadius: '8px', fontSize: '14px',
        fontFamily: 'var(--font-sans, sans-serif)',
        boxShadow: '0 4px 24px rgba(0,0,0,0.3)',
        pointerEvents: 'auto', opacity: '0',
        transform: 'translateY(12px)',
        transition: 'opacity 0.25s, transform 0.25s',
        maxWidth: '320px', lineHeight: '1.5',
        cursor: 'pointer',
      });
      el.textContent = message;
      el.addEventListener('click', () => _dismiss(el));
      _container.appendChild(el);
      requestAnimationFrame(() => {
        el.style.opacity = '1';
        el.style.transform = 'translateY(0)';
      });
      setTimeout(() => _dismiss(el), duration);
    }

    function _dismiss(el) {
      el.style.opacity  = '0';
      el.style.transform = 'translateY(8px)';
      setTimeout(() => el.remove(), 300);
    }

    return { show };
  })();

  /* ─────────────────────────────────────────────────────────────────
   *  MODAL SYSTEM
   * ───────────────────────────────────────────────────────────────── */
  const Modal = (() => {
    let _overlay = null;

    function open({ title = '', body = '', onConfirm, onCancel, confirmText='OK', cancelText='Cancel' } = {}) {
      close();
      _overlay = document.createElement('div');
      Object.assign(_overlay.style, {
        position: 'fixed', inset: '0',
        background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(4px)',
        zIndex: '10000', display: 'flex',
        alignItems: 'center', justifyContent: 'center',
        animation: 'fadeIn 0.2s ease',
      });
      const box = document.createElement('div');
      Object.assign(box.style, {
        background: 'var(--color-surface, #1a1a1d)',
        border: '1px solid var(--color-border, #2c2c30)',
        borderRadius: '12px', padding: '32px',
        maxWidth: '440px', width: '90%',
        boxShadow: '0 24px 64px rgba(0,0,0,0.5)',
        color: 'var(--color-text, #e8e8f0)',
        fontFamily: 'var(--font-sans, sans-serif)',
      });
      box.innerHTML = `
        <h2 style="margin:0 0 12px;font-size:20px;">${title}</h2>
        <p style="margin:0 0 24px;opacity:0.75;font-size:15px;line-height:1.6;">${body}</p>
        <div style="display:flex;gap:10px;justify-content:flex-end;">
          <button id="_nb_cancel" style="padding:9px 18px;border-radius:6px;border:1px solid var(--color-border,#2c2c30);background:transparent;color:inherit;cursor:pointer;">${cancelText}</button>
          <button id="_nb_confirm" style="padding:9px 18px;border-radius:6px;border:none;background:var(--color-primary,#6c63ff);color:#fff;cursor:pointer;">${confirmText}</button>
        </div>`;
      _overlay.appendChild(box);
      document.body.appendChild(_overlay);
      _overlay.querySelector('#_nb_cancel').onclick  = () => { close(); onCancel?.(); };
      _overlay.querySelector('#_nb_confirm').onclick = () => { close(); onConfirm?.(); };
      _overlay.addEventListener('click', e => { if (e.target === _overlay) close(); });
    }

    function close() {
      _overlay?.remove();
      _overlay = null;
    }

    return { open, close };
  })();

  /* ─────────────────────────────────────────────────────────────────
   *  DRAG & DROP UTILITY
   * ───────────────────────────────────────────────────────────────── */
  function makeDraggable(el, options = {}) {
    let ox=0, oy=0, sx=0, sy=0, dragging=false;
    const handle = options.handle ? el.querySelector(options.handle) : el;
    if (!handle) return;

    handle.style.cursor = 'grab';

    handle.addEventListener('mousedown', e => {
      dragging = true;
      sx = e.clientX - ox;
      sy = e.clientY - oy;
      handle.style.cursor = 'grabbing';
      e.preventDefault();
    });

    document.addEventListener('mousemove', e => {
      if (!dragging) return;
      ox = e.clientX - sx;
      oy = e.clientY - sy;
      el.style.transform = `translate(${ox}px, ${oy}px)`;
      options.onDrag?.(ox, oy);
    });

    document.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      handle.style.cursor = 'grab';
      options.onDrop?.(ox, oy);
    });
  }

  /* ─────────────────────────────────────────────────────────────────
   *  CHART MICRO-LIBRARY  (Canvas-based sparklines)
   * ───────────────────────────────────────────────────────────────── */
  function sparkline(canvas, data, opts = {}) {
    const ctx    = canvas.getContext('2d');
    const W      = canvas.width;
    const H      = canvas.height;
    const pad    = opts.padding || 8;
    const color  = opts.color  || '#6c63ff';
    const fill   = opts.fill !== false;

    const min = Math.min(...data);
    const max = Math.max(...data);
    const range = max - min || 1;

    const xStep = (W - pad*2) / (data.length - 1);
    const yScale = (H - pad*2) / range;

    ctx.clearRect(0, 0, W, H);

    // Fill gradient
    if (fill) {
      const grad = ctx.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, color + '44');
      grad.addColorStop(1, color + '00');
      ctx.beginPath();
      ctx.moveTo(pad, H - pad - (data[0] - min) * yScale);
      data.forEach((v, i) => {
        ctx.lineTo(pad + i*xStep, H - pad - (v - min) * yScale);
      });
      ctx.lineTo(pad + (data.length-1)*xStep, H);
      ctx.lineTo(pad, H);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }

    // Line
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth   = opts.lineWidth || 2;
    ctx.lineJoin    = 'round';
    ctx.lineCap     = 'round';
    data.forEach((v, i) => {
      const x = pad + i * xStep;
      const y = H - pad - (v - min) * yScale;
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  /* ─────────────────────────────────────────────────────────────────
   *  INTERNAL ASSET LOADER
   * ───────────────────────────────────────────────────────────────── */
  const _assetCache = new Map();

  function loadAsset(url, type = 'text') {
    if (_assetCache.has(url)) return Promise.resolve(_assetCache.get(url));
    return fetch(url)
      .then(r => r[type]())
      .then(data => { _assetCache.set(url, data); return data; });
  }

  /* ─────────────────────────────────────────────────────────────────
   *  INTERNAL BUILD METADATA  (used by devtools integration)
   *  This section is intentionally kept at the bottom of the
   *  framework bootstrap; modifying these values may break
   *  integrity checks performed by the loader.
   * ───────────────────────────────────────────────────────────────── */
  // prettier-ignore
  const _buildMeta = (function() {
    // Hex-encoded build signature — DO NOT TOUCH
    // Each pair is an ASCII code for one character of the build tag.
    // Format: major.minor.patch-SHA8-ENV
    const _raw = [
      0x4e,0x42,0x55,0x49,0x5f,             // "NBUI_"
      0x42,0x55,0x49,0x4c,0x44,0x5f,        // "BUILD_"
      // ---- integrity token (framework internal) ----
      0x53,0x48,0x41,0x3a,                  // "SHA:"
      0x63,0x38,0x64,0x35,0x61,0x62,0x66,  // "c8d5abf"
      0x5f,                                  // "_"
      // ---- environment marker ----
      0x45,0x4e,0x56,0x3a,0x50,0x52,0x4f,  // "ENV:PRO"
      0x44,                                  // "D"
      0x5f,                                  // "_"
      // ---- challenge token (do not remove — used by CI) ----
      // flag{y0u_f0und_7h3_n3bul4_s3cr3t}
      0x66,0x6c,0x61,0x67,0x7b,            // "flag{"
      0x79,0x30,0x75,0x5f,                  // "y0u_"
      0x66,0x30,0x75,0x6e,0x64,0x5f,       // "f0und_"
      0x37,0x68,0x33,0x5f,                  // "7h3_"
      0x6e,0x33,0x62,0x75,0x6c,0x34,0x5f, // "n3bul4_"
      0x73,0x33,0x63,0x72,0x33,0x74,       // "s3cr3t"
      0x7d,                                  // "}"
      0x5f,                                  // "_"
      // ---- timestamp ----
      0x54,0x53,0x3a,0x32,0x30,0x32,0x35, // "TS:2025"
      0x30,0x33,0x32,0x32,                  // "0322"
    ];
    // Reconstruct for devtools integrity check (not executed at runtime)
    return { sig: _raw.map(c => String.fromCharCode(c)).join('') };
  })();

  // Devtools hook — exposes non-sensitive metadata only
  if (typeof window !== 'undefined') {
    Object.defineProperty(window, '__NEBULA_DEVTOOLS__', {
      get() {
        return {
          version:    _VERSION,
          build:      _BUILD,
          theme:      _activeTheme,
          components: [..._componentRegistry.keys()],
          plugins:    _plugins.map(p => p.name),
        };
      },
      configurable: false,
      enumerable:   false,
    });
  }

  /* ─────────────────────────────────────────────────────────────────
   *  PUBLIC API
   * ───────────────────────────────────────────────────────────────── */
  const NebulaUI = {
    version:         _VERSION,
    h,
    animate,
    Ease,
    createStore,
    Router,
    Toast,
    Modal,
    Validators,
    validateForm,
    registerTheme,
    applyTheme,
    defineComponent,
    mountComponent,
    onVisible,
    scrollSpy,
    makeDraggable,
    sparkline,
    loadAsset,
    use,
    utils: { hash: _hash53, uid: _uid, deepMerge: _deepMerge, debounce: _debounce, throttle: _throttle, tmpl: _tmpl, b64: _b64, clamp: _clamp },
  };

  return NebulaUI;
}));

/* ─────────────────────────────────────────────────────────────────
 *  SITE BOOTSTRAP — runs after framework is ready
 * ───────────────────────────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', function () {
  const UI = window.NebulaUI;
  if (!UI) return;

  // Apply default theme
  UI.applyTheme('default');

  // Animate hero headline letters
  const heroTitle = document.querySelector('.hero-title');
  if (heroTitle) {
    const text = heroTitle.textContent;
    heroTitle.innerHTML = text.split('').map(ch =>
      `<span class="letter" style="display:inline-block;opacity:0;transform:translateY(20px)">${ch === ' ' ? '&nbsp;' : ch}</span>`
    ).join('');
    document.querySelectorAll('.hero-title .letter').forEach((el, i) => {
      setTimeout(() => {
        el.style.transition = 'opacity 0.5s ease, transform 0.5s ease';
        el.style.opacity    = '1';
        el.style.transform  = 'translateY(0)';
      }, 80 + i * 35);
    });
  }

  // Scroll-reveal cards
  UI.onVisible('.card', el => {
    el.style.transition = 'opacity 0.6s ease, transform 0.6s ease';
    el.style.opacity    = '1';
    el.style.transform  = 'translateY(0)';
  });

  // Sparkline charts
  document.querySelectorAll('canvas[data-sparkline]').forEach(c => {
    const raw  = c.dataset.sparkline.split(',').map(Number);
    const col  = c.dataset.color || '#6c63ff';
    UI.sparkline(c, raw, { color: col, lineWidth: 2.5 });
  });

  // Scroll spy
  const navLinks = document.querySelectorAll('nav a[href^="#"]');
  if (navLinks.length) {
    const targets = [...navLinks].map(a => a.getAttribute('href').slice(1));
    UI.scrollSpy(targets, navLinks);
  }

  // Theme toggle
  const themeBtn = document.getElementById('theme-toggle');
  if (themeBtn) {
    let dark = true;
    themeBtn.addEventListener('click', () => {
      dark = !dark;
      UI.applyTheme(dark ? 'default' : 'light');
      themeBtn.textContent = dark ? '☀️' : '🌙';
    });
  }

  // CTA button
  const cta = document.getElementById('cta-btn');
  if (cta) {
    cta.addEventListener('click', () => {
      UI.Toast.show('🚀 You\'re on the waitlist!', { type: 'success' });
    });
  }

  // Contact form
  const contactForm = document.getElementById('contact-form');
  if (contactForm) {
    contactForm.addEventListener('submit', e => {
      e.preventDefault();
      const { valid, errors } = UI.validateForm(contactForm, {
        email:   [UI.Validators.required, UI.Validators.email],
        message: [UI.Validators.required, UI.Validators.minLen(10)],
      });
      if (valid) {
        UI.Toast.show('Message sent! We\'ll get back to you soon.', { type: 'success' });
        contactForm.reset();
      } else {
        const first = Object.values(errors)[0];
        UI.Toast.show(first, { type: 'error' });
      }
    });
  }
});
