// Every Instagram-specific DOM selector and URL pattern lives here.
// Instagram changes its markup often; when something breaks, start in this file.
(function (root) {
  'use strict';
  const IGDL = (root.IGDL = root.IGDL || {});

  // First path segments that are not usernames.
  const RESERVED = new Set([
    'explore', 'direct', 'accounts', 'reels', 'reel', 'stories', 'p', 'tv', 'about',
    'legal', 'developer', 'emails', 'challenge', 'web', 'api', 'graphql', 'ajax',
    'static', 'data', 'privacy', 'terms', 'session', 'oauth', 'your_activity',
    'notifications', 'lite', 'nametag', 'directory', 'topics', 'locations', 'tags',
    'create', 'threads', 'press', 'help', 'invites', 'qr',
  ]);

  const SHORTCODE_RE = /\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,})/;

  const sel = {
    // A feed post / post page / post modal.
    article: 'article',
    // Links that point at a post or reel (used to find an article's shortcode).
    postLinks: 'a[href*="/p/"], a[href*="/reel/"], a[href*="/tv/"]',
    // The timestamp link inside a post points at the post itself.
    timeLink: 'a[href] time',
    // Post modal opened from a profile grid.
    dialog: 'div[role="dialog"]',
    main: 'main',
    // Elements that can show a post's media.
    media: 'img, video',

    shortcodeFromHref(href) {
      if (!href) return null;
      const m = String(href).match(SHORTCODE_RE);
      return m ? m[1] : null;
    },

    /**
     * Work out what kind of page we're on from the URL path.
     * @returns {{type:'post',shortcode:string}|{type:'story',username:string,mediaId:string|null}|
     *           {type:'highlight',reelId:string}|{type:'profile',username:string}|{type:'feed'}}
     */
    pageContext(pathname) {
      const path = pathname || '/';
      let m;
      if ((m = path.match(/^\/stories\/highlights\/(\d+)/))) {
        return { type: 'highlight', reelId: 'highlight:' + m[1] };
      }
      if ((m = path.match(/^\/stories\/([^/]+)\/(\d+)/))) {
        return { type: 'story', username: decodeURIComponent(m[1]), mediaId: m[2] };
      }
      if ((m = path.match(/^\/stories\/([^/]+)\/?$/))) {
        return { type: 'story', username: decodeURIComponent(m[1]), mediaId: null };
      }
      if ((m = path.match(/^\/(?:[^/]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,})/))) {
        return { type: 'post', shortcode: m[1] };
      }
      if ((m = path.match(/^\/([A-Za-z0-9._]+)\/?(?:tagged\/?|reels\/?|saved\/?)?$/)) && !RESERVED.has(m[1].toLowerCase())) {
        return { type: 'profile', username: m[1] };
      }
      return { type: 'feed' };
    },
  };

  IGDL.sel = sel;
})(globalThis);
