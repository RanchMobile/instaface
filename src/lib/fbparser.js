// Turns Facebook GraphQL / preloaded JSON into the same flat items the Instagram parser makes.
// Like the Instagram parser, it walks the whole payload looking for photo- and video-shaped
// objects, so it keeps working when Facebook reshuffles the wrappers around them.
(function (root) {
  'use strict';
  const IGDL = (root.IGDL = root.IGDL || {});

  const MAX_DEPTH = 250; // Facebook's preloaded data is nested very deeply.

  const area = (c) => (c && c.width && c.height ? c.width * c.height : 0);
  const unique = (arr) => [...new Set(arr.filter(Boolean))];
  const isHttps = (u) => typeof u === 'string' && u.startsWith('https://');

  // The file name part of a CDN URL; the same for every size of one image.
  function fileKey(url) {
    if (!isHttps(url)) return '';
    try {
      const p = new URL(url).pathname;
      return p.slice(p.lastIndexOf('/') + 1);
    } catch (_) {
      return '';
    }
  }

  // Keys under which a Photo node carries a downloadable image, and keys that only help matching.
  const PHOTO_KEYS = ['image', 'viewer_image', 'photo_image', 'full_image', 'massive_image', 'largest_image', 'image_high_res'];
  const PREVIEW_KEYS = ['preview_image', 'blurred_image', 'thumbnail_image', 'previewImage'];

  function imageObj(o) {
    if (!o || typeof o !== 'object') return null;
    const url = o.uri || o.url || o.src;
    return isHttps(url) ? { url, width: Number(o.width) || 0, height: Number(o.height) || 0 } : null;
  }

  function videoSources(n) {
    const out = [];
    const add = (url, q) => { if (isHttps(url)) out.push({ url, q }); };
    const legacy = n.videoDeliveryLegacyFields || {};
    add(n.browser_native_hd_url, 2); add(legacy.browser_native_hd_url, 2);
    add(n.playable_url_quality_hd, 2); add(n.hd_src, 2); add(n.hdSrc, 2);
    add(n.browser_native_sd_url, 1); add(legacy.browser_native_sd_url, 1);
    add(n.playable_url, 1); add(n.sd_src, 1); add(n.sdSrc, 1);
    const resp = (n.videoDeliveryResponseFragment && n.videoDeliveryResponseFragment.videoDeliveryResponseResult) ||
      n.videoDeliveryResponseResult || n;
    if (Array.isArray(resp.progressive_urls)) {
      for (const p of resp.progressive_urls) {
        if (!p || p.failure_reason) continue;
        const quality = (p.metadata && p.metadata.quality) || '';
        add(p.progressive_url, /hd/i.test(quality) ? 2 : 1);
      }
    }
    return out.sort((a, b) => b.q - a.q);
  }

  function idOf(n) {
    for (const v of [n.id, n.videoId, n.video_id, n.fbid]) {
      if ((typeof v === 'string' && /^\d+$/.test(v)) || (typeof v === 'number' && Number.isSafeInteger(v))) return String(v);
    }
    return '';
  }

  function isVideoNode(n) {
    if (n.__typename && !/video/i.test(n.__typename)) return false;
    return !!idOf(n) && videoSources(n).length > 0;
  }

  function isPhotoNode(n) {
    return n.__typename === 'Photo' && !!idOf(n) && PHOTO_KEYS.some((k) => imageObj(n[k]));
  }

  const nameOf = (o) => (o && typeof o.name === 'string' && o.name ? o.name : null);

  function timeOf(n) {
    return Number(n.created_time || n.creation_time || n.publish_time || n.created_at || 0) || 0;
  }

  function entryBase(n, ctx) {
    return {
      id: idOf(n),
      shortcode: null,
      username: nameOf(n.owner) || nameOf(n.video_owner) || nameOf(n.creation_story && n.creation_story.short_form_video_context && n.creation_story.short_form_video_context.video_owner) || ctx.username || 'facebook',
      takenAt: timeOf(n) || ctx.takenAt || 0,
      source: ctx.source || 'post',
      site: 'facebook',
    };
  }

  function videoItem(n, ctx) {
    const base = entryBase(n, ctx);
    const best = videoSources(n)[0];
    const thumbs = [
      n.preferred_thumbnail && n.preferred_thumbnail.image, n.thumbnailImage, n.thumbnail_image,
      n.image, n.first_frame_thumbnail, n.previewImage,
    ].map(imageObj).filter(Boolean);
    const entry = {
      ...base,
      index: 1, total: 1, childId: base.id,
      kind: 'video',
      url: best.url,
      quality: best.q,
      width: Number(n.width || n.original_width) || 0,
      height: Number(n.height || n.original_height) || 0,
      thumb: thumbs.length ? thumbs[0].url : '',
      keys: unique([...thumbs.map((t) => fileKey(t.url)), fileKey(best.url)]),
    };
    return { ...base, reelId: ctx.reelId || null, entries: [entry] };
  }

  function photoItem(n, ctx) {
    const base = entryBase(n, ctx);
    const cands = PHOTO_KEYS.map((k) => imageObj(n[k])).filter(Boolean);
    const previews = PREVIEW_KEYS.map((k) => imageObj(n[k])).filter(Boolean);
    const best = cands.reduce((a, b) => (area(b) > area(a) ? b : a));
    const bySize = [...cands, ...previews].sort((a, b) => area(a) - area(b));
    const thumb = bySize.find((c) => c.width >= 300) || best;
    const entry = {
      ...base,
      index: 1, total: 1, childId: base.id,
      kind: 'image',
      url: best.url,
      quality: 0,
      width: best.width,
      height: best.height,
      thumb: thumb.url,
      keys: unique([...cands, ...previews].map((c) => fileKey(c.url))),
    };
    return { ...base, reelId: ctx.reelId || null, entries: [entry] };
  }

  /**
   * Walk any Facebook JSON payload.
   * @returns {{items:object[], reels:object[], users:object[], groups:{groupId:string,itemIds:string[]}[]}}
   *   groups: media that belong to the same post (an album/multi-photo post).
   */
  function extract(json) {
    const items = [];
    const reels = new Map();
    const groups = [];
    let anon = 0;

    function walk(node, ctx, depth) {
      if (!node || typeof node !== 'object' || depth > MAX_DEPTH) return;
      if (Array.isArray(node)) {
        for (const n of node) walk(n, ctx, depth + 1);
        return;
      }

      const media = isVideoNode(node) ? videoItem(node, ctx) : isPhotoNode(node) ? photoItem(node, ctx) : null;
      if (media) {
        items.push(media);
        if (ctx.group && !ctx.group.itemIds.includes(media.id)) ctx.group.itemIds.push(media.id);
        if (ctx.reelId) {
          const r = reels.get(ctx.reelId);
          if (!r.itemIds.includes(media.id)) r.itemIds.push(media.id);
        }
        return;
      }

      let next = ctx;
      // A story bucket: { id, story_bucket_owner: { name }, unified_stories: { edges: [...] } }
      if (node.story_bucket_owner && node.id != null) {
        const reelId = 'story:' + node.id;
        const username = nameOf(node.story_bucket_owner) || ctx.username;
        if (!reels.has(reelId)) reels.set(reelId, { reelId, username: username || 'facebook', title: null, itemIds: [] });
        next = { ...ctx, reelId, username, source: 'story' };
      }
      // A post: its actors are the owner, its attachments the media.
      const actor = Array.isArray(node.actors) ? nameOf(node.actors[0]) : null;
      if (actor || timeOf(node)) {
        next = { ...next, username: actor || next.username, takenAt: timeOf(node) || next.takenAt };
      }
      if (Array.isArray(node.attachments) || (node.all_subattachments && Array.isArray(node.all_subattachments.nodes))) {
        const groupId = 'post:' + (typeof node.id === 'string' ? node.id : typeof node.post_id === 'string' ? node.post_id : 'anon' + ++anon);
        const group = { groupId, itemIds: [] };
        groups.push(group);
        next = { ...next, group };
      }

      for (const k in node) {
        if (Object.prototype.hasOwnProperty.call(node, k)) walk(node[k], next, depth + 1);
      }
    }

    walk(json, {}, 0);
    return {
      items,
      reels: [...reels.values()].filter((r) => r.itemIds.length),
      users: [],
      groups: groups.filter((g) => g.itemIds.length > 1),
    };
  }

  IGDL.fbparser = { extract, fileKey, videoSources };
})(globalThis);
