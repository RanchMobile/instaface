// Turns Instagram API JSON (REST v1, web GraphQL, or legacy GraphQL) into flat media entries.
// The walker looks for media-shaped objects anywhere in the payload, so it keeps working
// when Instagram reshuffles the wrapper structure of its responses.
(function (root) {
  'use strict';
  const IGDL = (root.IGDL = root.IGDL || {});

  const area = (c) => (c && c.width && c.height ? c.width * c.height : 0);

  function pickLargest(list) {
    if (!Array.isArray(list)) return null;
    let best = null;
    for (const c of list) {
      if (c && c.url && (!best || area(c) > area(best))) best = c;
    }
    return best;
  }

  // Smallest candidate that is still at least 300px wide; good enough for a thumbnail.
  function pickThumb(list) {
    if (!Array.isArray(list)) return null;
    const sorted = list.filter((c) => c && c.url).sort((a, b) => area(a) - area(b));
    return sorted.find((c) => (c.width || 0) >= 300) || sorted[sorted.length - 1] || null;
  }

  // The file name part of a CDN URL. It's the same for every size of the same image,
  // so it lets us match an <img> on the page to an API entry.
  function fileKey(url) {
    if (!url || typeof url !== 'string' || url.startsWith('blob:') || url.startsWith('data:')) return '';
    try {
      const p = new URL(url, 'https://www.instagram.com/').pathname;
      return p.slice(p.lastIndexOf('/') + 1);
    } catch (_) {
      return '';
    }
  }

  function imageCandidates(node) {
    const c = node.image_versions2 && node.image_versions2.candidates;
    if (Array.isArray(c) && c.length) return c;
    if (Array.isArray(node.display_resources) && node.display_resources.length) {
      return node.display_resources.map((r) => ({ url: r.src, width: r.config_width, height: r.config_height }));
    }
    if (node.display_url) {
      const d = node.dimensions || {};
      return [{ url: node.display_url, width: d.width || 0, height: d.height || 0 }];
    }
    return [];
  }

  function mediaOf(node) {
    const images = imageCandidates(node);
    const img = pickLargest(images);
    const thumb = pickThumb(images);
    const keys = images.map((c) => fileKey(c.url)).filter(Boolean);
    const vid = pickLargest(node.video_versions);
    if (vid) {
      return {
        kind: 'video', url: vid.url, width: vid.width || 0, height: vid.height || 0,
        thumb: thumb ? thumb.url : '', keys: unique([...keys, fileKey(vid.url)]),
      };
    }
    if (node.is_video && node.video_url) {
      const d = node.dimensions || {};
      return {
        kind: 'video', url: node.video_url, width: d.width || 0, height: d.height || 0,
        thumb: thumb ? thumb.url : '', keys: unique([...keys, fileKey(node.video_url)]),
      };
    }
    if (img) {
      return {
        kind: 'image', url: img.url, width: img.width || 0, height: img.height || 0,
        thumb: (thumb || img).url, keys: unique(keys),
      };
    }
    return null;
  }

  const unique = (arr) => [...new Set(arr.filter(Boolean))];

  // Prefer string ids: numeric `pk` values can exceed 2^53 and lose precision in JSON.parse.
  function idOf(node) {
    if (!node) return '';
    if (typeof node.id === 'string' && /^\d/.test(node.id)) return node.id.split('_')[0];
    if (typeof node.pk === 'string') return node.pk;
    if (typeof node.pk_id === 'string') return node.pk_id;
    const raw = node.pk != null ? node.pk : node.id;
    return raw == null ? '' : String(raw).split('_')[0];
  }

  function isMediaItem(node) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
    if (node.pk == null && node.id == null) return false;
    return !!(
      (node.image_versions2 && Array.isArray(node.image_versions2.candidates)) ||
      Array.isArray(node.video_versions) ||
      Array.isArray(node.carousel_media) ||
      node.edge_sidecar_to_children ||
      node.display_url ||
      Array.isArray(node.display_resources)
    );
  }

  function sourceOf(node, ctx) {
    if (ctx.source) return ctx.source;
    if (node.product_type === 'story') return 'story';
    if (node.product_type === 'clips') return 'reel';
    return 'post';
  }

  /** Normalize one API media item (single, video or carousel) into an item with entries. */
  function normalizeItem(node, ctx = {}) {
    const id = idOf(node);
    const base = {
      id,
      shortcode: node.code || node.shortcode || null,
      username: (node.user && node.user.username) || (node.owner && node.owner.username) || ctx.username || 'unknown',
      takenAt: Number(node.taken_at || node.taken_at_timestamp || 0),
      source: sourceOf(node, ctx),
    };

    let children = node.carousel_media;
    if (!Array.isArray(children) && node.edge_sidecar_to_children) {
      children = (node.edge_sidecar_to_children.edges || []).map((e) => e && e.node).filter(Boolean);
    }

    const entries = [];
    if (Array.isArray(children) && children.length) {
      children.forEach((c, i) => {
        const m = mediaOf(c);
        if (m) entries.push({ ...base, index: i + 1, childId: idOf(c) || `${id}_${i + 1}`, ...m });
      });
    } else {
      const m = mediaOf(node);
      if (m) entries.push({ ...base, index: 1, childId: id, ...m });
    }
    entries.forEach((e) => { e.total = entries.length; });

    return {
      id,
      shortcode: base.shortcode,
      username: base.username,
      takenAt: base.takenAt,
      source: base.source,
      reelId: ctx.reelId || null,
      entries,
    };
  }

  /**
   * Walk any JSON payload and collect media items, story reels and username → user id pairs.
   * @returns {{items: object[], reels: object[], users: {username:string,id:string}[]}}
   */
  function extract(json) {
    const items = [];
    const reels = [];
    const users = [];

    function walk(node, ctx, depth) {
      if (!node || typeof node !== 'object' || depth > 60) return;
      if (Array.isArray(node)) {
        for (const n of node) walk(n, ctx, depth + 1);
        return;
      }
      if (isMediaItem(node)) {
        const it = normalizeItem(node, ctx);
        if (it.id && it.entries.length) items.push(it);
        const owner = node.user || node.owner;
        if (owner && typeof owner.username === 'string') {
          const uid = idOf(owner);
          if (uid) users.push({ username: owner.username, id: uid });
        }
        return; // carousel children are already handled
      }

      let next = ctx;
      // A story reel: { id, user, items: [...] }. Highlights have ids like "highlight:123".
      if (Array.isArray(node.items) && node.user && node.id != null && node.items.some(isMediaItem)) {
        const reelId = String(node.id);
        const isHighlight = reelId.startsWith('highlight:');
        const username = node.user.username || ctx.username || 'unknown';
        next = { reelId, username, source: isHighlight ? 'highlight' : 'story' };
        reels.push({
          reelId,
          username,
          title: node.title || null,
          itemIds: node.items.filter(isMediaItem).map(idOf),
        });
        if (!isHighlight && node.user.username) users.push({ username: node.user.username, id: reelId });
      } else if (typeof node.username === 'string' && (node.pk != null || node.id != null) && node.profile_pic_url) {
        const uid = idOf(node);
        if (uid) users.push({ username: node.username, id: uid });
      }

      for (const k in node) {
        if (Object.prototype.hasOwnProperty.call(node, k)) walk(node[k], next, depth + 1);
      }
    }

    walk(json, {}, 0);
    return { items, reels, users };
  }

  IGDL.parser = { extract, normalizeItem, isMediaItem, fileKey, idOf };
})(globalThis);
