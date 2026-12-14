// Fallback calls to Instagram's web API, used when an item isn't already cached from the page.
// Requests are same-origin from instagram.com, so the browser sends the user's own session cookies.
(function (root) {
  'use strict';
  const IGDL = (root.IGDL = root.IGDL || {});
  const { parser, store } = IGDL;

  const APP_ID = '936619743392459';
  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

  /** Decode a post shortcode (e.g. "C1a2B3c4D5e") into its numeric media id. */
  function shortcodeToId(code) {
    let id = 0n;
    for (const ch of String(code).slice(0, 11)) {
      const v = ALPHABET.indexOf(ch);
      if (v < 0) throw new Error(`Invalid shortcode: ${code}`);
      id = id * 64n + BigInt(v);
    }
    return id.toString();
  }

  async function igFetch(path) {
    const csrf = (document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/) || [])[1];
    const headers = { 'x-ig-app-id': APP_ID, 'x-requested-with': 'XMLHttpRequest' };
    if (csrf) headers['x-csrftoken'] = csrf;
    const res = await fetch(path, { credentials: 'include', headers });
    if (res.status === 401 || res.status === 403) throw new Error('Instagram refused the request — are you logged in?');
    if (res.status === 429) throw new Error('Instagram is rate-limiting requests; wait a minute and try again.');
    if (!res.ok) throw new Error(`Instagram API error ${res.status}`);
    return res.json();
  }

  async function ensurePost(shortcode) {
    let it = store.getByShortcode(shortcode);
    if (it && it.entries.length) return it;
    const id = shortcodeToId(shortcode);
    it = store.getById(id);
    if (it && it.entries.length) return it;
    store.ingest(parser.extract(await igFetch(`/api/v1/media/${id}/info/`)));
    return store.getByShortcode(shortcode) || store.getById(id);
  }

  async function ensureReel(reelId, { force = false } = {}) {
    const cached = store.getReel(reelId);
    if (cached && !force) return cached;
    store.ingest(parser.extract(await igFetch(`/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(reelId)}`)));
    return store.getReel(reelId);
  }

  async function userIdFor(username) {
    const known = store.userIdFor(username);
    if (known) return known;
    const json = await igFetch(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`);
    const id = json && json.data && json.data.user && json.data.user.id;
    if (!id) throw new Error(`Couldn't find user @${username}`);
    store.setUserId(username, id);
    return String(id);
  }

  async function ensureUserStories(username, opts) {
    return ensureReel(await userIdFor(username), opts);
  }

  IGDL.api = { shortcodeToId, ensurePost, ensureReel, ensureUserStories, userIdFor };
})(globalThis);
