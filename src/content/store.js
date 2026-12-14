// In-memory cache of every media item the page has loaded, for the life of the tab.
(function (root) {
  'use strict';
  const IGDL = (root.IGDL = root.IGDL || {});

  const byId = new Map();     // media id -> item
  const byCode = new Map();   // shortcode -> media id
  const reels = new Map();    // reel id ("123" or "highlight:456") -> { reelId, username, title, itemIds }
  const userIds = new Map();  // lowercase username -> user id
  const groupOf = new Map();  // media id -> Set of media ids in the same post (Facebook albums)
  const keyIndex = new Map(); // CDN file name -> media id
  let seq = 0;

  // Facebook sends the same video many times, sometimes with only the SD file: keep the best.
  const score = (it) => it.entries.reduce((n, e) => n + (e.quality || 0) * 1e12 + (e.width || 0) * (e.height || 0), 0);

  function indexKeys(item) {
    for (const e of item.entries) for (const k of e.keys || []) keyIndex.set(k, item.id);
  }
  function patchEntries(item) {
    for (const e of item.entries) {
      e.username = item.username;
      e.source = item.source;
      if (!e.shortcode && item.shortcode) e.shortcode = item.shortcode;
    }
  }

  function ingestItem(it) {
    const prev = byId.get(it.id);
    if (!prev) {
      it.seq = ++seq;
      byId.set(it.id, it);
    } else {
      if (it.site === 'facebook') {
        if (it.entries.length > prev.entries.length || score(it) >= score(prev)) {
          prev.entries = it.entries.map((e) => ({ ...e, keys: unique([...(e.keys || []), ...prev.entries.flatMap((p) => p.keys || [])]) }));
        }
        if (prev.username === 'facebook' && it.username !== 'facebook') prev.username = it.username;
      } else if (it.entries.length >= prev.entries.length) prev.entries = it.entries;
      if (!prev.shortcode && it.shortcode) prev.shortcode = it.shortcode;
      if (prev.username === 'unknown' && it.username !== 'unknown') prev.username = it.username;
      if (!prev.reelId && it.reelId) prev.reelId = it.reelId;
      if (it.reelId) prev.source = it.source; // story context is more specific than "post"
      if (!prev.takenAt && it.takenAt) prev.takenAt = it.takenAt;
      patchEntries(prev);
    }
    const stored = byId.get(it.id);
    indexKeys(stored);
    if (stored.shortcode) byCode.set(stored.shortcode, stored.id);
  }

  const unique = (arr) => [...new Set(arr.filter(Boolean))];

  function ingestGroup(g) {
    const all = new Set(g.itemIds);
    for (const id of g.itemIds) for (const other of groupOf.get(id) || []) all.add(other);
    for (const id of all) groupOf.set(id, all);
  }

  function ingestReel(r) {
    const prev = reels.get(r.reelId);
    if (!prev) {
      reels.set(r.reelId, { ...r, itemIds: [...r.itemIds] });
      return;
    }
    // Full reels_media responses list every item; tray responses may list only a few.
    if (r.itemIds.length >= prev.itemIds.length) prev.itemIds = [...r.itemIds];
    else for (const id of r.itemIds) if (!prev.itemIds.includes(id)) prev.itemIds.push(id);
    if (prev.username === 'unknown') prev.username = r.username;
    if (!prev.title && r.title) prev.title = r.title;
  }

  const store = {
    ingest({ items = [], reels: rs = [], users = [], groups = [] } = {}) {
      items.forEach(ingestItem);
      rs.forEach(ingestReel);
      groups.forEach(ingestGroup);
      for (const u of users) if (u.username && u.id) userIds.set(u.username.toLowerCase(), String(u.id));
    },
    getById: (id) => byId.get(String(id)) || null,
    getByShortcode(code) {
      const id = byCode.get(code);
      return id ? byId.get(id) || null : null;
    },
    getReel: (reelId) => reels.get(String(reelId)) || null,
    reelEntries(reel) {
      if (!reel) return [];
      return reel.itemIds.map((id) => byId.get(id)).filter(Boolean).flatMap((i) => i.entries);
    },
    userIdFor: (username) => userIds.get(String(username).toLowerCase()) || null,
    setUserId: (username, id) => userIds.set(String(username).toLowerCase(), String(id)),
    /** The entry whose CDN file name matches one of keys, if any. */
    entryByKeys(keys) {
      for (const k of keys) {
        const it = byId.get(keyIndex.get(k));
        const e = it && it.entries.find((x) => x.keys && x.keys.includes(k));
        if (e) return e;
      }
      return null;
    },
    /** Every media id posted together with id (including id itself). */
    groupIds: (id) => [...(groupOf.get(String(id)) || [String(id)])],
    /** Every item, in the order it was loaded. */
    all: () => [...byId.values()].sort((a, b) => a.seq - b.seq),
    /** All non-story items in the order they were loaded. */
    posts: () => [...byId.values()].filter((i) => !i.reelId).sort((a, b) => a.seq - b.seq),
  };

  IGDL.store = store;
})(globalThis);
