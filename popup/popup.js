'use strict';

const DEFAULTS = { folder: 'Instagram', fbFolder: 'Facebook', saveAs: false };
const $ = (s) => document.querySelector(s);

const state = {
  tabId: null,
  groups: [],     // [{ title, subtitle, entries }]
  filter: 'all',  // all | image | video
  selected: new Set(), // keys "g:i"
};

const keyOf = (g, i) => `${g}:${i}`;
const visible = (e) => state.filter === 'all' || e.kind === state.filter;

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function showState(msg) {
  const c = $('#content');
  c.replaceChildren(el('p', 'state muted', msg));
  $('#toolbar').hidden = true;
  updateCount();
}

function updateCount() {
  const n = state.selected.size;
  const btn = $('#download');
  btn.textContent = `Download selected (${n})`;
  btn.disabled = n === 0;
}

function render() {
  const c = $('#content');
  c.replaceChildren();
  let shown = 0;
  state.groups.forEach((group, g) => {
    const idx = group.entries.map((e, i) => i).filter((i) => visible(group.entries[i]));
    if (!idx.length) return;
    shown += idx.length;

    const box = el('section', 'group');
    const head = el('div', 'group-head');
    head.append(el('span', '', group.title));
    if (group.entries.length > 1) {
      const toggle = el('button', 'link', 'Toggle');
      toggle.type = 'button';
      toggle.addEventListener('click', () => {
        const all = idx.every((i) => state.selected.has(keyOf(g, i)));
        idx.forEach((i) => (all ? state.selected.delete(keyOf(g, i)) : state.selected.add(keyOf(g, i))));
        render();
      });
      head.append(toggle);
    }

    const grid = el('div', 'grid');
    for (const i of idx) {
      const e = group.entries[i];
      const k = keyOf(g, i);
      const tile = el('label', 'tile');
      tile.title = `${e.kind === 'video' ? 'Video' : 'Photo'} ${i + 1}${e.width ? ` · ${e.width}×${e.height}` : ''}`;
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = state.selected.has(k);
      cb.setAttribute('aria-label', tile.title);
      cb.addEventListener('change', () => {
        cb.checked ? state.selected.add(k) : state.selected.delete(k);
        updateCount();
      });
      const ph = el('span', 'ph', e.kind === 'video' ? '▶' : '🖼');
      const img = el('img');
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => img.remove());
      img.src = e.thumb || (e.kind === 'image' ? e.url : '');
      tile.append(ph, img, cb);
      if (group.entries.length > 1) tile.append(el('span', 'num', String(i + 1)));
      if (e.kind === 'video') tile.append(el('span', 'badge', '▶ Video'));
      grid.append(tile);
    }
    box.append(head, grid);
    c.append(box);
  });

  if (!shown) {
    c.append(el('p', 'state muted', state.groups.length ? 'Nothing matches this filter.' : 'No media found on this page yet.'));
  }
  $('#toolbar').hidden = !state.groups.length;
  updateCount();
}

async function load(extra = {}) {
  showState('Loading…');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https:\/\/(www\.instagram\.com|(www|web)\.facebook\.com)\//.test(tab.url || '')) {
    $('#subtitle').textContent = '';
    $('#loadStories').hidden = true;
    return showState('Open instagram.com or facebook.com in this tab to see its photos and videos here.');
  }
  state.tabId = tab.id;
  chrome.tabs.sendMessage(tab.id, { type: 'igdl:list', ...extra }, (res) => {
    if (chrome.runtime.lastError) {
      return showState('Reload the tab (the extension was just installed or updated), then try again.');
    }
    if (!res || !res.ok) return showState((res && res.error) || 'Could not read media from this page.');

    state.groups = res.groups || [];
    state.selected.clear();
    if (res.preselect) state.groups.forEach((g, gi) => g.entries.forEach((_, i) => state.selected.add(keyOf(gi, i))));

    const total = state.groups.reduce((n, g) => n + g.entries.length, 0);
    $('#title').textContent = res.title || 'Media Saver';
    $('#subtitle').textContent = res.note || `${total} item${total === 1 ? '' : 's'} found`;
    $('#loadStories').hidden = !res.canLoadStories;
    $('#loadStories').textContent = res.context && res.context.type === 'highlight'
      ? 'Reload this highlight'
      : 'Load all stories from this user';
    render();
  });
}

function download() {
  const entries = [];
  state.groups.forEach((g, gi) => g.entries.forEach((e, i) => { if (state.selected.has(keyOf(gi, i))) entries.push(e); }));
  if (!entries.length) return;
  const btn = $('#download');
  btn.disabled = true;
  btn.textContent = 'Starting downloads…';
  chrome.runtime.sendMessage({ type: 'igdl:download', entries }, (res) => {
    if (chrome.runtime.lastError || !res || !res.ok) {
      btn.textContent = 'Download failed — try again';
      btn.disabled = false;
      return;
    }
    btn.textContent = `Downloading ${res.queued} file${res.queued === 1 ? '' : 's'}…`;
    setTimeout(updateCount, 1800);
  });
}

// ---- wiring
for (const b of document.querySelectorAll('.seg button')) {
  b.addEventListener('click', () => {
    state.filter = b.dataset.filter;
    document.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    render();
  });
}
$('#selAll').addEventListener('click', () => {
  state.groups.forEach((g, gi) => g.entries.forEach((e, i) => { if (visible(e)) state.selected.add(keyOf(gi, i)); }));
  render();
});
$('#selNone').addEventListener('click', () => {
  state.groups.forEach((g, gi) => g.entries.forEach((e, i) => { if (visible(e)) state.selected.delete(keyOf(gi, i)); }));
  render();
});
$('#reload').addEventListener('click', () => load());
$('#loadStories').addEventListener('click', () => load({ loadStories: true }));
$('#download').addEventListener('click', download);

chrome.storage.sync.get(DEFAULTS).then((s) => {
  $('#folder').value = s.folder;
  $('#fbFolder').value = s.fbFolder;
  $('#saveAs').checked = !!s.saveAs;
});
$('#folder').addEventListener('change', (e) => chrome.storage.sync.set({ folder: e.target.value.trim() || DEFAULTS.folder }));
$('#fbFolder').addEventListener('change', (e) => chrome.storage.sync.set({ fbFolder: e.target.value.trim() || DEFAULTS.fbFolder }));
$('#saveAs').addEventListener('change', (e) => chrome.storage.sync.set({ saveAs: e.target.checked }));

load();
