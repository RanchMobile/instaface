// Shared by both sites: receives API responses copied by src/page/hook.js, reads the JSON
// embedded in the page, and feeds everything through a site parser into the store.
(function (root) {
  'use strict';
  const IGDL = (root.IGDL = root.IGDL || {});

  function parseText(text) {
    if (typeof text !== 'string') return null;
    const body = text.replace(/^for \(;;\);/, '');
    try {
      return JSON.parse(body);
    } catch (_) {
      // GraphQL responses can stream several JSON documents separated by newlines.
      const docs = [];
      for (const line of body.split(/\r?\n/)) {
        const l = line.trim().replace(/^for \(;;\);/, '');
        if (!l) continue;
        try { docs.push(JSON.parse(l)); } catch (_) { /* skip */ }
      }
      return docs.length ? docs : null;
    }
  }

  /**
   * @param {{extract:(json:any)=>object, embedded:RegExp, label:string}} opts
   * @returns {{ingestText:(t:string)=>void, scanEmbedded:()=>void}}
   */
  function start({ extract, embedded, label }) {
    const seen = new WeakSet();

    function ingestText(text) {
      const json = parseText(text);
      if (json == null) return;
      try {
        IGDL.store.ingest(extract(json));
      } catch (e) {
        console.warn(`[${label}] parse failed`, e);
      }
    }

    // Pages loaded directly (not via in-app navigation) embed their first data as JSON <script>s.
    function scanEmbedded() {
      for (const s of document.querySelectorAll('script[type="application/json"]')) {
        if (seen.has(s)) continue;
        seen.add(s);
        const t = s.textContent;
        if (t && t.length > 100 && embedded.test(t)) ingestText(t);
      }
    }

    window.addEventListener('message', (ev) => {
      if (ev.source !== window || !ev.data || ev.data.type !== '__IGDL_MEDIA__') return;
      ingestText(ev.data.text);
    });
    window.postMessage({ type: '__IGDL_READY__' }, location.origin);

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scanEmbedded, { once: true });
    else scanEmbedded();

    return { ingestText, scanEmbedded };
  }

  IGDL.bridge = { start, parseText };
})(globalThis);
