// Every Facebook-specific DOM selector and URL pattern lives here.
// Facebook changes its markup often; when something breaks on facebook.com, start in this file.
(function (root) {
  'use strict';
  const IGDL = (root.IGDL = root.IGDL || {});

  const fbsel = {
    // Elements that can show a photo or video.
    media: 'img, video',
    // Containers that hold one post (feed unit), or an open media viewer / dialog.
    unit: '[aria-posinset], [role="article"], div[role="dialog"], [data-pagelet^="FeedUnit"]',
    main: '[role="main"]',
    // Smallest rendered size (px) for an <img>/<video> to get a download button.
    minSize: 160,

    /**
     * The photo or video a link points at, if any.
     * @returns {{kind:'photo'|'video', id:string}|null}
     */
    mediaRefFromHref(href) {
      if (!href) return null;
      let u;
      try {
        u = new URL(href, 'https://www.facebook.com/');
      } catch (_) {
        return null;
      }
      if (!/(^|\.)facebook\.com$/i.test(u.hostname)) return null;
      const p = u.pathname;
      const q = u.searchParams;
      let m;
      if (/^\/(?:photo|photo\.php)\/?$/.test(p) && /^\d+$/.test(q.get('fbid') || '')) return { kind: 'photo', id: q.get('fbid') };
      if ((m = p.match(/\/photos\/(?:[^/]+\/)?(\d{6,})\/?$/))) return { kind: 'photo', id: m[1] };
      if (/^\/watch(?:\/live)?\/?$/.test(p) && /^\d+$/.test(q.get('v') || '')) return { kind: 'video', id: q.get('v') };
      if ((m = p.match(/^\/(?:reel|reels)\/(\d{6,})/))) return { kind: 'video', id: m[1] };
      if ((m = p.match(/\/videos\/(?:[^/]+\/)?(\d{6,})\/?$/))) return { kind: 'video', id: m[1] };
      if (p === '/video.php' && /^\d+$/.test(q.get('v') || '')) return { kind: 'video', id: q.get('v') };
      return null;
    },

    /**
     * What kind of Facebook page this is.
     * @returns {{type:'photo'|'video',id:string}|{type:'story',bucketId:string}|{type:'feed'}}
     */
    pageContext(href) {
      const ref = fbsel.mediaRefFromHref(href);
      if (ref) return { type: ref.kind, id: ref.id };
      let path = '/';
      try { path = new URL(href, 'https://www.facebook.com/').pathname; } catch (_) { /* default */ }
      const m = path.match(/^\/stories\/(\d+)/);
      if (m) return { type: 'story', bucketId: m[1] };
      return { type: 'feed' };
    },
  };

  IGDL.fbsel = fbsel;
})(globalThis);
