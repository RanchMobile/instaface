// Facebook content-script entry point (ISOLATED world).
// - Feeds Facebook's GraphQL / preloaded data into the store.
// - Shows a small download bar on whichever photo or video the mouse is over.
// - Shows a floating bar on photo, video, reel and story pages.
// - Answers the toolbar popup.
(function (root) {
  'use strict';
  const IGDL = root.IGDL;
  const { fbparser, fbsel, store, overlay } = IGDL;
  const { el, isolate, toast, openPicker, closePicker, download, visibleArea, icons } = overlay;
  const { fileKey } = fbparser;

  const bridge = IGDL.bridge.start({
    extract: fbparser.extract,
    embedded: /browser_native_[hs]d_url|playable_url|progressive_url|"__typename":"Photo"/,
    label: 'Media Saver (Facebook)',
  });

  // ------------------------------------------------------------------ media element → entry

  const isOurs = (node) => !!(node && node.closest && node.closest('.igdl-bar, .igdl-backdrop, .igdl-toast'));

  function bigEnough(node) {
    const r = node.getBoundingClientRect();
    return r.width >= fbsel.minSize && r.height >= fbsel.minSize;
  }

  // Largest URL an <img> offers (srcset "url 2x" / "url 960w" entries, or src).
  function bestImgSrc(img) {
    let best = img.currentSrc || img.src, bestScore = 0;
    for (const part of (img.srcset || '').split(',')) {
      const [url, desc = '1x'] = part.trim().split(/\s+/);
      const n = parseFloat(desc) || 0;
      if (url && n > bestScore) { best = url; bestScore = n; }
    }
    return best;
  }

  function imgKeys(img) {
    const srcs = [img.currentSrc, img.src];
    for (const part of (img.srcset || '').split(',')) srcs.push(part.trim().split(/\s+/)[0]);
    return [...new Set(srcs.map(fileKey).filter(Boolean))];
  }

  // Photo/video ids referenced by links around node, nearest ancestor first
  // (never looking further out than stopAt, or 12 levels when there's no stopAt).
  function nearbyRefs(node, kind, stopAt) {
    let level = 0;
    for (let a = node; a && a !== document.body && (stopAt || level < 12); a = a.parentElement, level++) {
      const refs = [];
      const self = a.tagName === 'A' ? [a] : [];
      for (const link of [...self, ...a.querySelectorAll('a[href]')]) {
        const ref = fbsel.mediaRefFromHref(link.getAttribute('href'));
        if (ref && (!kind || ref.kind === kind) && !refs.some((r) => r.id === ref.id)) refs.push(ref);
      }
      if (refs.length) return refs;
      if (a === stopAt) break;
    }
    return [];
  }

  function synth(kind, url, id, extra = {}) {
    return {
      id: id || fileKey(url) || 'media', childId: id || '', shortcode: null, username: 'facebook', takenAt: 0,
      source: 'post', site: 'facebook', index: 1, total: 1, kind, url, width: 0, height: 0,
      thumb: kind === 'image' ? url : '', keys: [fileKey(url)].filter(Boolean), ...extra,
    };
  }

  const entryOf = (id) => {
    const it = id && store.getById(id);
    return it && it.entries.length ? it.entries[0] : null;
  };

  function entryForImg(img) {
    const hit = store.entryByKeys(imgKeys(img));
    if (hit) return hit;
    const url = bestImgSrc(img);
    if (!/^https:\/\/[^/]*fbcdn\.net\//.test(url || '')) return null;
    // A lone <img> inside a photo link: that's the photo's id.
    const link = img.closest('a[href]');
    const ref = link && fbsel.mediaRefFromHref(link.getAttribute('href'));
    if (ref && ref.kind === 'photo' && entryOf(ref.id)) return entryOf(ref.id);
    const r = img.getBoundingClientRect();
    return synth('image', url, ref && ref.kind === 'photo' ? ref.id : '', {
      width: img.naturalWidth || Math.round(r.width), height: img.naturalHeight || Math.round(r.height),
    });
  }

  // Ask the page (src/page/hook.js) which video a <video> element is playing.
  let probeSeq = 0;
  function probeVideo(video) {
    return new Promise((resolve) => {
      const nonce = `p${++probeSeq}_${Math.random().toString(36).slice(2)}`;
      const done = (r) => {
        window.removeEventListener('message', onMsg);
        clearTimeout(timer);
        video.removeAttribute('data-igdl-probe');
        resolve(r);
      };
      const onMsg = (ev) => {
        const d = ev.data;
        if (ev.source !== window || !d || d.type !== '__IGDL_PROBE_RES__' || d.nonce !== nonce) return;
        done({ id: String(d.id || ''), hd: String(d.hd || ''), sd: String(d.sd || '') });
      };
      const timer = setTimeout(() => done({ id: '', hd: '', sd: '' }), 700);
      video.setAttribute('data-igdl-probe', nonce);
      window.addEventListener('message', onMsg);
      window.postMessage({ type: '__IGDL_PROBE__', nonce }, location.origin);
    });
  }

  async function entryForVideo(video) {
    const p = await probeVideo(video);
    if (entryOf(p.id)) return entryOf(p.id);

    const unit = video.closest(fbsel.unit);
    for (const ref of nearbyRefs(video, 'video', unit)) if (entryOf(ref.id)) return entryOf(ref.id);

    const ctx = fbsel.pageContext(location.href);
    if (ctx.type === 'video' && entryOf(ctx.id) && !unit) return entryOf(ctx.id);

    // A thumbnail <img> next to the video (before it starts playing) or the poster.
    const keys = [fileKey(video.poster)];
    const box = video.parentElement && video.parentElement.parentElement;
    if (box) for (const img of box.querySelectorAll('img')) keys.push(...imgKeys(img));
    const byThumb = store.entryByKeys(keys.filter(Boolean));
    if (byThumb && byThumb.kind === 'video') return byThumb;

    if (p.hd || p.sd) return synth('video', p.hd || p.sd, p.id, { quality: p.hd ? 2 : 1 });
    if (ctx.type === 'video' && entryOf(ctx.id)) return entryOf(ctx.id);
    return null;
  }

  const entryForMedia = (node) => (node.tagName === 'VIDEO' ? entryForVideo(node) : Promise.resolve(entryForImg(node)));

  const keyOfEntry = (e) => (e.id && e.id !== 'media' ? `id:${e.id}` : `url:${e.url}`);

  function addUnique(list, entries) {
    const seen = new Set(list.map(keyOfEntry));
    for (const e of entries) {
      if (e && !seen.has(keyOfEntry(e))) { seen.add(keyOfEntry(e)); list.push(e); }
    }
    return list;
  }

  // Every media item in the post (or viewer) that contains node.
  async function entriesAround(node, first) {
    const out = first ? [first] : [];
    const groupFor = (e) => (e && e.id ? store.groupIds(e.id).map(entryOf) : []);
    addUnique(out, groupFor(first));
    const unit = node.closest(fbsel.unit);
    if (!unit) return out;
    for (const ref of nearbyRefs(unit, null, unit)) addUnique(out, [entryOf(ref.id), ...groupFor(entryOf(ref.id))]);
    const media = [...unit.querySelectorAll(fbsel.media)].filter((m) => !isOurs(m) && bigEnough(m));
    addUnique(out, await Promise.all(media.map(entryForMedia)));
    return out;
  }

  const titleFor = (entries) => {
    const owner = (entries.find((e) => e.username && e.username !== 'facebook') || {}).username;
    return owner ? `Facebook · ${owner}` : 'Facebook';
  };

  // ------------------------------------------------------------------ button bars

  function makeBar(getTarget, extraClass) {
    const bar = el('div', `igdl-bar ${extraClass}`);
    isolate(bar);
    const mk = (title, icon) => {
      const b = el('button', 'igdl-bar__btn');
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.innerHTML = icon;
      bar.append(b);
      return b;
    };
    const dl = mk('Download this photo or video', icons.download);
    const all = mk('Download everything in this post', icons.all);
    const pick = mk('Choose items to download', icons.grid);

    const run = (fn) => async (ev) => {
      ev.preventDefault();
      if (bar.classList.contains('igdl-bar--busy')) return;
      const target = getTarget();
      if (!target) return toast('Point at a photo or video first');
      bar.classList.add('igdl-bar--busy');
      try {
        await fn(target);
      } catch (err) {
        toast(err && err.message ? err.message : String(err));
      } finally {
        bar.classList.remove('igdl-bar--busy');
      }
    };

    dl.addEventListener('click', run(async (t) => {
      const e = await entryForMedia(t);
      if (e) download([e]);
      else toast(t.tagName === 'VIDEO'
        ? "Couldn't find this video's file yet — let it play for a moment, then try again"
        : "Couldn't find this photo's file");
    }));
    all.addEventListener('click', run(async (t) => {
      const list = await entriesAround(t, await entryForMedia(t));
      if (!list.length) return toast('No downloadable media found here');
      download(list);
    }));
    pick.addEventListener('click', run(async (t) => {
      const list = await entriesAround(t, await entryForMedia(t));
      openPicker(titleFor(list), list);
    }));
    return bar;
  }

  // ---- hover bar: follows the photo/video under the mouse

  let hoverTarget = null;
  let hoverBar = null;
  let hideTimer = 0;

  function mediaAt(x, y) {
    const hits = document.elementsFromPoint(x, y);
    if (hits.some(isOurs)) return undefined; // over our own UI: keep the current target
    for (const h of hits.slice(0, 12)) {
      if ((h.tagName === 'IMG' || h.tagName === 'VIDEO') && bigEnough(h)) return h;
    }
    // Facebook often lays transparent elements over media: look inside the nearest post.
    const unit = hits[0] && hits[0].closest(fbsel.unit);
    if (unit) {
      for (const m of unit.querySelectorAll(fbsel.media)) {
        const r = m.getBoundingClientRect();
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom && bigEnough(m)) return m;
      }
    }
    return null;
  }

  function placeHoverBar() {
    if (!hoverBar || !hoverTarget || !hoverTarget.isConnected) return hideHoverBar();
    const r = hoverTarget.getBoundingClientRect();
    hoverBar.style.left = `${Math.max(4, Math.min(r.left + 8, innerWidth - 140))}px`;
    hoverBar.style.top = `${Math.max(4, Math.min(r.top + 8, innerHeight - 48))}px`;
    hoverBar.hidden = false;
  }

  function hideHoverBar() {
    hoverTarget = null;
    if (hoverBar) hoverBar.hidden = true;
  }

  let moveQueued = false;
  function onMove(ev) {
    if (moveQueued) return;
    moveQueued = true;
    requestAnimationFrame(() => {
      moveQueued = false;
      const m = mediaAt(ev.clientX, ev.clientY);
      if (m === undefined) { clearTimeout(hideTimer); return; }
      if (m) {
        clearTimeout(hideTimer);
        if (!hoverBar) {
          hoverBar = makeBar(() => hoverTarget, 'igdl-bar--hover');
          document.documentElement.appendChild(hoverBar);
        }
        hoverTarget = m;
        placeHoverBar();
      } else if (hoverTarget) {
        clearTimeout(hideTimer);
        hideTimer = setTimeout(hideHoverBar, 400);
      }
    });
  }

  // ---- floating bar on photo / video / reel / story pages

  let floatingBar = null;

  function mostVisibleMedia() {
    let best = null, bestArea = 0;
    for (const m of document.querySelectorAll(fbsel.media)) {
      if (isOurs(m) || !bigEnough(m)) continue;
      const a = visibleArea(m, document.body);
      if (a > bestArea) { best = m; bestArea = a; }
    }
    return best;
  }

  function updateFloating() {
    const show = fbsel.pageContext(location.href).type !== 'feed';
    if (show && !floatingBar) floatingBar = makeBar(mostVisibleMedia, 'igdl-bar--floating');
    if (floatingBar) {
      if (show && !floatingBar.isConnected) document.documentElement.appendChild(floatingBar);
      floatingBar.hidden = !show;
    }
  }

  // ------------------------------------------------------------------ popup API

  function groupsFor(items) {
    const done = new Set();
    const groups = [];
    for (const it of items) {
      if (done.has(it.id)) continue;
      const ids = store.groupIds(it.id);
      const entries = ids.map(entryOf).filter(Boolean);
      ids.forEach((id) => done.add(id));
      if (!entries.length) continue;
      groups.push({
        title: `${it.username}${entries.length > 1 ? ` · ${entries.length} items` : ''}`,
        subtitle: it.source,
        entries,
      });
    }
    return groups;
  }

  async function listForPopup() {
    const ctx = fbsel.pageContext(location.href);
    let title = 'Facebook media';
    let note = null;
    let groups = [];

    if (ctx.type === 'photo' || ctx.type === 'video') {
      const it = store.getById(ctx.id);
      const shown = mostVisibleMedia();
      const extra = shown ? await entryForMedia(shown) : null;
      if (it) {
        title = `${ctx.type === 'video' ? 'Video' : 'Photo'} by ${it.username}`;
        groups = groupsFor([it]);
      }
      if (extra && !(it && store.groupIds(it.id).includes(extra.id))) {
        groups.unshift({ title: 'Showing now', subtitle: extra.kind, entries: [extra] });
      }
      if (!groups.length) note = 'This item hasn’t loaded yet — let it finish loading, then refresh.';
    } else if (ctx.type === 'story') {
      const reel = store.getReel(`story:${ctx.bucketId}`);
      const entries = store.reelEntries(reel);
      title = reel ? `Stories · ${reel.username}` : 'Stories';
      if (entries.length) groups.push({ title, subtitle: 'story', entries });
      else note = 'No stories loaded yet — let the story play, then refresh.';
    } else {
      title = 'Media loaded on this page';
      groups = groupsFor(store.all().filter((i) => i.site === 'facebook' && !i.reelId).slice(-200));
      if (!groups.length) note = 'Scroll your feed to load posts, or open a photo, video, reel or story.';
    }

    return { context: ctx, title, note, groups, canLoadStories: false, preselect: ctx.type !== 'feed' };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'igdl:list') return false;
    listForPopup()
      .then((r) => sendResponse({ ok: true, ...r }))
      .catch((e) => sendResponse({ ok: false, error: e && e.message ? e.message : String(e) }));
    return true;
  });

  // ------------------------------------------------------------------ start

  let scheduled = false;
  function scan() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      try {
        bridge.scanEmbedded();
        updateFloating();
      } catch (e) {
        console.warn('[Media Saver (Facebook)]', e);
      }
    }, 300);
  }

  function start() {
    new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
    document.addEventListener('mousemove', onMove, { passive: true });
    window.addEventListener('scroll', () => { if (hoverTarget) placeHoverBar(); }, { passive: true, capture: true });
    let lastHref = location.href;
    setInterval(() => {
      if (location.href !== lastHref) {
        lastHref = location.href;
        closePicker();
        hideHoverBar();
        scan();
      }
    }, 400);
    scan();
  }

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})(globalThis);
