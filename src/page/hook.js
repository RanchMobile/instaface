// Runs in the page's MAIN world at document_start.
// Wraps fetch and XMLHttpRequest so Instagram's and Facebook's own API responses (which carry
// the direct CDN URLs for images and videos) are forwarded to the extension's content script.
(() => {
  'use strict';
  if (window.__igdlHooked) return;
  window.__igdlHooked = true;

  const MEDIA_MSG = '__IGDL_MEDIA__';
  const READY_MSG = '__IGDL_READY__';
  const MAX_BUFFER = 100;

  let ready = false;
  const buffer = [];

  const isInteresting = (url) => /\/api\/v1\/|\/graphql|\/api\/graphql|\/ajax\//.test(url || '');
  const hasMedia = (text) =>
    typeof text === 'string' &&
    text.length > 50 &&
    /image_versions2|video_versions|display_url|browser_native_[hs]d_url|playable_url|progressive_url|"__typename":"Photo"/.test(text);

  function emit(text, url) {
    if (!hasMedia(text)) return;
    const msg = { type: MEDIA_MSG, url: String(url || ''), text };
    if (ready) {
      window.postMessage(msg, location.origin);
    } else {
      buffer.push(msg);
      if (buffer.length > MAX_BUFFER) buffer.shift();
    }
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.type !== READY_MSG) return;
    ready = true;
    while (buffer.length) window.postMessage(buffer.shift(), location.origin);
  });

  // ---- React probe (Facebook)
  // Facebook plays videos from blob: URLs, so a <video> element doesn't say which video it is.
  // Its React props do: the content script tags an element and asks; we answer with what we find.
  const PROBE_MSG = '__IGDL_PROBE__';
  const PROBE_RES = '__IGDL_PROBE_RES__';
  const ID_KEYS = ['videoID', 'videoId', 'video_id', 'videoFBID'];
  const HD_KEYS = ['hdSrc', 'hd_src', 'browser_native_hd_url', 'playable_url_quality_hd'];
  const SD_KEYS = ['sdSrc', 'sd_src', 'browser_native_sd_url', 'playable_url'];

  function scanProps(props, out, depth) {
    if (!props || typeof props !== 'object' || depth > 3) return;
    for (const k of Object.keys(props)) {
      let v;
      try { v = props[k]; } catch (_) { continue; }
      if (!out.id && ID_KEYS.includes(k) && (typeof v === 'string' || typeof v === 'number') && /^\d+$/.test(String(v))) out.id = String(v);
      else if (!out.hd && HD_KEYS.includes(k) && typeof v === 'string' && v.startsWith('https://')) out.hd = v;
      else if (!out.sd && SD_KEYS.includes(k) && typeof v === 'string' && v.startsWith('https://')) out.sd = v;
      else if (v && typeof v === 'object' && !(v instanceof Node) && k !== 'children' && k !== '_owner') scanProps(v, out, depth + 1);
    }
  }

  function probe(node) {
    const out = { id: '', hd: '', sd: '' };
    const key = Object.keys(node).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
    let fiber = key ? node[key] : null;
    for (let i = 0; fiber && i < 60 && !(out.id && (out.hd || out.sd)); i++, fiber = fiber.return) {
      try { scanProps(fiber.memoizedProps, out, 0); } catch (_) { /* keep going */ }
    }
    return out;
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.type !== PROBE_MSG) return;
    const nonce = String(ev.data.nonce || '');
    let result = { id: '', hd: '', sd: '' };
    try {
      const node = document.querySelector(`[data-igdl-probe="${CSS.escape(nonce)}"]`);
      if (node) result = probe(node);
    } catch (_) { /* answer with nothing */ }
    window.postMessage({ type: PROBE_RES, nonce, ...result }, location.origin);
  });

  // ---- fetch
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const p = origFetch.apply(this, args);
      try {
        const input = args[0];
        const url = typeof input === 'string' ? input : (input && input.url) || String(input);
        if (isInteresting(url)) {
          p.then((res) => {
            try {
              res.clone().text().then((t) => emit(t, url)).catch(() => {});
            } catch (_) { /* body already used */ }
          }).catch(() => {});
        }
      } catch (_) { /* never break the page */ }
      return p;
    };
  }

  // ---- XMLHttpRequest
  const XHR = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (XHR) {
    const origOpen = XHR.open;
    const origSend = XHR.send;
    XHR.open = function (method, url, ...rest) {
      try { this.__igdlUrl = String(url); } catch (_) {}
      return origOpen.call(this, method, url, ...rest);
    };
    XHR.send = function (...args) {
      try {
        if (isInteresting(this.__igdlUrl)) {
          this.addEventListener('load', () => {
            try {
              let text = null;
              if (this.responseType === '' || this.responseType === 'text') text = this.responseText;
              else if (this.responseType === 'json') text = JSON.stringify(this.response);
              if (text) emit(text, this.__igdlUrl);
            } catch (_) {}
          });
        }
      } catch (_) {}
      return origSend.apply(this, args);
    };
  }
})();
