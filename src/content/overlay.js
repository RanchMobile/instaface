// In-page UI: download buttons on posts, a floating bar for stories/reels/post pages,
// and a picker modal for choosing which items to save.
(function (root) {
  'use strict';
  const IGDL = (root.IGDL = root.IGDL || {});
  const { sel, store, api, parser } = IGDL;

  const ICON_DOWNLOAD =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M11 3h2v9.17l3.59-3.58L18 10l-6 6-6-6 1.41-1.41L11 12.17V3zM5 18h14v2H5z"/></svg>';
  const ICON_ALL =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M3 3h12v2H5v10H3V3zm4 4h14v14H7V7zm2 2v10h10V9H9zm4 1h2v4.17l1.59-1.58L18 14l-4 4-4-4 1.41-1.41L13 14.17V10z"/></svg>';
  const ICON_GRID =
    '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M4 4h7v7H4V4zm9 0h7v7h-7V4zM4 13h7v7H4v-7zm9 0h7v7h-7v-7z"/></svg>';

  // ------------------------------------------------------------------ helpers

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // Keep Instagram from reacting to clicks/keys on our UI (likes on double-tap, story navigation…).
  function isolate(node) {
    for (const t of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'touchstart', 'touchend', 'keydown', 'keyup']) {
      node.addEventListener(t, (e) => e.stopPropagation());
    }
  }

  let toastTimer = 0;
  function toast(msg) {
    let t = document.getElementById('igdl-toast');
    if (!t) {
      t = el('div', 'igdl-toast');
      t.id = 'igdl-toast';
      t.setAttribute('role', 'status');
      document.documentElement.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('igdl-toast--show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('igdl-toast--show'), 3200);
  }

  const forSw = (e) => ({
    url: e.url, kind: e.kind, id: e.id, childId: e.childId, shortcode: e.shortcode,
    username: e.username, takenAt: e.takenAt, source: e.source, index: e.index, total: e.total, site: e.site,
  });

  function download(entries) {
    if (!entries || !entries.length) return toast('Nothing selected');
    try {
      chrome.runtime.sendMessage({ type: 'igdl:download', entries: entries.map(forSw) }, (res) => {
        if (chrome.runtime.lastError) return toast('Extension unavailable — reload the page');
        if (res && res.ok) toast(`Downloading ${res.queued} file${res.queued === 1 ? '' : 's'}…`);
        else toast(`Download failed: ${(res && res.error) || 'unknown error'}`);
      });
    } catch (_) {
      toast('The extension was updated — reload the page');
    }
  }

  // ------------------------------------------------------------------ current item detection

  // Visible area of an element after clipping by overflow-hidden ancestors and the viewport.
  function visibleArea(node, stopAt) {
    const r = node.getBoundingClientRect();
    let x1 = r.left, y1 = r.top, x2 = r.right, y2 = r.bottom;
    for (let a = node.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
        const ar = a.getBoundingClientRect();
        x1 = Math.max(x1, ar.left); y1 = Math.max(y1, ar.top);
        x2 = Math.min(x2, ar.right); y2 = Math.min(y2, ar.bottom);
      }
      if (a === stopAt) break;
    }
    x1 = Math.max(x1, 0); y1 = Math.max(y1, 0);
    x2 = Math.min(x2, innerWidth); y2 = Math.min(y2, innerHeight);
    return Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  }

  function mostVisibleMedia(rootEl) {
    let best = null, bestArea = 0;
    for (const m of rootEl.querySelectorAll(sel.media)) {
      const r = m.getBoundingClientRect();
      if (r.width < 150 || r.height < 150) continue; // avatars, icons
      const a = visibleArea(m, rootEl);
      if (a > bestArea) { best = m; bestArea = a; }
    }
    return best;
  }

  function matchByFile(mediaEl, entries) {
    const srcs = [];
    if (mediaEl.tagName === 'IMG') {
      srcs.push(mediaEl.currentSrc, mediaEl.src);
      for (const part of (mediaEl.srcset || '').split(',')) srcs.push(part.trim().split(/\s+/)[0]);
    } else {
      srcs.push(mediaEl.poster, mediaEl.currentSrc, mediaEl.src);
    }
    const keys = new Set(srcs.map(parser.fileKey).filter(Boolean));
    if (!keys.size) return null;
    return entries.find((e) => e.keys && e.keys.some((k) => keys.has(k))) || null;
  }

  // Carousel dots: a row of n empty divs where exactly one has a different class (the active one).
  function activeDotIndex(rootEl, n) {
    if (n < 3) return -1; // with two dots there's no "odd one out"
    for (const box of rootEl.querySelectorAll('div')) {
      const kids = box.children;
      if (kids.length !== n) continue;
      const classes = [];
      let ok = true;
      for (const k of kids) {
        if (k.tagName !== 'DIV' || k.childElementCount) { ok = false; break; }
        classes.push(k.className);
      }
      if (!ok) continue;
      const counts = new Map();
      for (const c of classes) counts.set(c, (counts.get(c) || 0) + 1);
      if (counts.size !== 2) continue;
      const odd = [...counts].find(([, c]) => c === 1);
      if (odd) return classes.indexOf(odd[0]);
    }
    return -1;
  }

  /** Best guess at which entry is on screen inside rootEl, or null if unsure. */
  function currentEntry(rootEl, entries) {
    if (entries.length === 1) return entries[0];
    const m = mostVisibleMedia(rootEl);
    if (m) {
      const hit = matchByFile(m, entries);
      if (hit) return hit;
    }
    const dot = activeDotIndex(rootEl, entries.length);
    if (dot >= 0) return entries[dot];
    if (m) {
      const sameKind = entries.filter((e) => e.kind === (m.tagName === 'VIDEO' ? 'video' : 'image'));
      if (sameKind.length === 1) return sameKind[0];
    }
    return null;
  }

  // ------------------------------------------------------------------ picker modal

  function closePicker() {
    const old = document.getElementById('igdl-picker');
    if (old) old.remove();
  }

  function openPicker(title, entries) {
    closePicker();
    if (!entries.length) return toast('No media found');

    const backdrop = el('div', 'igdl-backdrop');
    backdrop.id = 'igdl-picker';
    isolate(backdrop);
    const modal = el('div', 'igdl-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-label', 'Choose media to download');

    const head = el('div', 'igdl-modal__head');
    const titleBox = el('div', 'igdl-modal__titlebox');
    titleBox.append(el('div', 'igdl-modal__title', title), el('div', 'igdl-modal__sub', `${entries.length} item${entries.length === 1 ? '' : 's'}`));
    const closeBtn = el('button', 'igdl-icon-btn', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close');
    head.append(titleBox, closeBtn);

    const tools = el('div', 'igdl-modal__tools');
    tools.append(el('span', 'igdl-muted', 'Select:'));
    const selButtons = [['All', () => true], ['None', () => false], ['Photos', (e) => e.kind === 'image'], ['Videos', (e) => e.kind === 'video']];

    const grid = el('div', 'igdl-grid');
    const boxes = [];
    entries.forEach((e, i) => {
      const tile = el('label', 'igdl-tile');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = true;
      const img = el('img');
      img.src = e.thumb || (e.kind === 'image' ? e.url : '');
      img.alt = `${e.kind} ${i + 1}`;
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      tile.append(cb, img, el('span', 'igdl-tile__num', String(i + 1)));
      if (e.kind === 'video') tile.append(el('span', 'igdl-tile__badge', '▶ Video'));
      grid.append(tile);
      boxes.push(cb);
    });

    const foot = el('div', 'igdl-modal__foot');
    const dlBtn = el('button', 'igdl-btn igdl-btn--primary');
    dlBtn.type = 'button';
    foot.append(dlBtn);

    const refresh = () => {
      const n = boxes.filter((b) => b.checked).length;
      dlBtn.textContent = `Download selected (${n})`;
      dlBtn.disabled = n === 0;
    };
    grid.addEventListener('change', refresh);
    for (const [label, pred] of selButtons) {
      const b = el('button', 'igdl-chip', label);
      b.type = 'button';
      b.addEventListener('click', () => { boxes.forEach((cb, i) => { cb.checked = pred(entries[i]); }); refresh(); });
      tools.append(b);
    }
    refresh();

    dlBtn.addEventListener('click', () => {
      download(entries.filter((_, i) => boxes[i].checked));
      closePicker();
    });
    closeBtn.addEventListener('click', closePicker);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closePicker(); });
    backdrop.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePicker(); });

    modal.append(head, tools, grid, foot);
    backdrop.append(modal);
    document.body.appendChild(backdrop);
    dlBtn.focus();
  }

  // ------------------------------------------------------------------ resolving what a button refers to

  /** For the current URL: the entries to offer, plus the one on screen if known. */
  async function resolveContext() {
    const ctx = sel.pageContext(location.pathname);
    const dialog = document.querySelector(sel.dialog);
    if (ctx.type === 'post') {
      const it = await api.ensurePost(ctx.shortcode);
      if (!it) throw new Error('No media found for this post');
      return { title: `@${it.username}`, entries: it.entries, root: dialog || document.querySelector(sel.main) || document.body };
    }
    if (ctx.type === 'story') {
      let reel = await api.ensureUserStories(ctx.username);
      if (ctx.mediaId && reel && !reel.itemIds.includes(ctx.mediaId)) {
        reel = await api.ensureUserStories(ctx.username, { force: true });
      }
      const entries = store.reelEntries(reel);
      if (!entries.length) throw new Error(`No active stories for @${ctx.username}`);
      const item = ctx.mediaId ? store.getById(ctx.mediaId) : null;
      return { title: `Stories · @${ctx.username}`, entries, current: item ? item.entries[0] : null, root: document.body };
    }
    if (ctx.type === 'highlight') {
      const reel = await api.ensureReel(ctx.reelId);
      const entries = store.reelEntries(reel);
      if (!entries.length) throw new Error('No items found in this highlight');
      const name = reel.title ? `“${reel.title}”` : 'Highlight';
      return { title: `${name} · @${reel.username}`, entries, root: document.body };
    }
    throw new Error('Open a post, reel or story first');
  }

  function shortcodeForArticle(article) {
    const t = article.querySelector(sel.timeLink);
    if (t) {
      const c = sel.shortcodeFromHref(t.closest('a').getAttribute('href'));
      if (c) return c;
    }
    const counts = new Map();
    for (const a of article.querySelectorAll(sel.postLinks)) {
      const c = sel.shortcodeFromHref(a.getAttribute('href'));
      if (c) counts.set(c, (counts.get(c) || 0) + 1);
    }
    let best = null, max = 0;
    for (const [c, n] of counts) if (n > max) { best = c; max = n; }
    if (best) return best;
    const ctx = sel.pageContext(location.pathname);
    return ctx.type === 'post' ? ctx.shortcode : null;
  }

  async function resolveArticle(article) {
    const code = shortcodeForArticle(article);
    if (!code) throw new Error("Couldn't identify this post");
    const it = await api.ensurePost(code);
    if (!it) throw new Error('No media found for this post');
    return { title: `@${it.username}`, entries: it.entries, root: article };
  }

  // ------------------------------------------------------------------ button bars

  function makeBar(resolve, extraClass) {
    const bar = el('div', `igdl-bar ${extraClass}`);
    isolate(bar);
    const dl = el('button', 'igdl-bar__btn');
    dl.type = 'button';
    dl.title = 'Download what is showing';
    dl.setAttribute('aria-label', dl.title);
    dl.innerHTML = ICON_DOWNLOAD;
    const pick = el('button', 'igdl-bar__btn');
    pick.type = 'button';
    pick.title = 'Choose items to download';
    pick.setAttribute('aria-label', pick.title);
    pick.innerHTML = ICON_GRID;
    const all = el('button', 'igdl-bar__btn');
    all.type = 'button';
    all.title = 'Download all items in this post';
    all.setAttribute('aria-label', all.title);
    all.innerHTML = ICON_ALL;
    bar.append(dl, all, pick);

    const run = (fn) => async (e) => {
      e.preventDefault();
      if (bar.classList.contains('igdl-bar--busy')) return;
      bar.classList.add('igdl-bar--busy');
      try {
        await fn(await resolve());
      } catch (err) {
        toast(err && err.message ? err.message : String(err));
      } finally {
        bar.classList.remove('igdl-bar--busy');
      }
    };

    dl.addEventListener('click', run((r) => {
      const entry = r.current || currentEntry(r.root, r.entries);
      if (entry) download([entry]);
      else {
        toast("Couldn't tell which item is showing — pick from the list");
        openPicker(r.title, r.entries);
      }
    }));
    all.addEventListener('click', run((r) => download(r.entries)));
    pick.addEventListener('click', run((r) => openPicker(r.title, r.entries)));
    return bar;
  }

  let floatingBar = null;

  function decorateArticles() {
    for (const article of document.querySelectorAll(sel.article)) {
      if (article.querySelector(':scope > .igdl-bar')) continue;
      if (!article.querySelector(sel.media)) continue;
      if (getComputedStyle(article).position === 'static') article.style.position = 'relative';
      article.appendChild(makeBar(() => resolveArticle(article), 'igdl-bar--inline'));
    }
  }

  function updateFloating() {
    const ctx = sel.pageContext(location.pathname);
    let show = ctx.type === 'story' || ctx.type === 'highlight';
    if (ctx.type === 'post') {
      // Skip the floating bar when the post is already shown in a decorated <article>.
      show = ![...document.querySelectorAll(sel.article)].some(
        (a) => a.querySelector(':scope > .igdl-bar') && shortcodeForArticle(a) === ctx.shortcode
      );
    }
    if (show && !floatingBar) {
      floatingBar = makeBar(resolveContext, 'igdl-bar--floating');
    }
    if (floatingBar) {
      if (show && !floatingBar.isConnected) document.documentElement.appendChild(floatingBar);
      floatingBar.hidden = !show;
    }
  }

  let scheduled = false;
  function scan() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      try {
        decorateArticles();
        updateFloating();
      } catch (e) {
        console.warn('[IG Media Saver]', e);
      }
    }, 250);
  }

  function init() {
    const start = () => {
      new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
      // Instagram is a single-page app; poll for URL changes it makes with pushState.
      let lastHref = location.href;
      setInterval(() => {
        if (location.href !== lastHref) {
          lastHref = location.href;
          closePicker();
          scan();
        }
      }, 400);
      scan();
    };
    if (document.body) start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });
  }

  IGDL.overlay = {
    init, toast, openPicker, closePicker, download, currentEntry, el, isolate, visibleArea,
    icons: { download: ICON_DOWNLOAD, all: ICON_ALL, grid: ICON_GRID },
  };
})(globalThis);
