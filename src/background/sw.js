// Background service worker: saves media through chrome.downloads with tidy file names.
// Only files on Instagram's / Facebook's CDNs (cdninstagram.com, fbcdn.net) are accepted.
'use strict';

const DEFAULTS = { folder: 'Instagram', fbFolder: 'Facebook', saveAs: false };
const ALLOWED_HOST = /(^|\.)(cdninstagram\.com|fbcdn\.net)$/i;
const GAP_MS = 250;

function isAllowed(entry) {
  try {
    const u = new URL(entry.url);
    return u.protocol === 'https:' && ALLOWED_HOST.test(u.hostname);
  } catch (_) {
    return false;
  }
}

function safe(s, fallback) {
  const out = String(s == null ? '' : s)
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 80);
  return out || fallback;
}

function extFor(entry) {
  try {
    const m = new URL(entry.url).pathname.toLowerCase().match(/\.(jpe?g|png|webp|heic|mp4|mov|m4v)$/);
    if (m) return m[1] === 'jpeg' ? 'jpg' : m[1];
  } catch (_) { /* fall through */ }
  return entry.kind === 'video' ? 'mp4' : 'jpg';
}

function dateStr(ts) {
  if (!ts) return 'undated';
  const d = new Date(Number(ts) * 1000);
  return isNaN(d) ? 'undated' : d.toISOString().slice(0, 10);
}

function filenameFor(entry, settings) {
  const isFb = entry.site === 'facebook';
  const folder = String((isFb ? settings.fbFolder : settings.folder) || '')
    .split(/[\\/]+/)
    .map((p) => safe(p, ''))
    .filter(Boolean)
    .join('/');
  const user = safe(entry.username, 'unknown');
  const isStory = entry.source === 'story' || entry.source === 'highlight';
  let ident;
  if (isStory) ident = `story_${safe(entry.id, 'media')}`;
  else if (isFb) ident = `${entry.kind === 'video' ? 'video' : 'photo'}_${safe(entry.id, 'media')}`;
  else ident = safe(entry.shortcode || entry.id, 'media');
  const idx = entry.total > 1 ? `_${entry.index}` : '';
  const name = `${user}_${dateStr(entry.takenAt)}_${ident}${idx}.${extFor(entry)}`;
  return [folder, user, name].filter(Boolean).join('/');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let chain = Promise.resolve();

async function enqueue(entries) {
  const settings = await chrome.storage.sync.get(DEFAULTS);
  const valid = entries.filter(isAllowed);
  // Asking for a location once per file is only sensible for a single download.
  const saveAs = !!settings.saveAs && valid.length === 1;
  chain = chain.then(async () => {
    for (const entry of valid) {
      try {
        await chrome.downloads.download({
          url: entry.url,
          filename: filenameFor(entry, settings),
          conflictAction: 'uniquify',
          saveAs,
        });
      } catch (err) {
        console.warn('[IG Media Saver] download failed', entry.url, err);
      }
      await sleep(GAP_MS);
    }
  });
  return { queued: valid.length, skipped: entries.length - valid.length };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== 'igdl:download') return false;
  const entries = Array.isArray(msg.entries) ? msg.entries : [];
  enqueue(entries)
    .then((r) => sendResponse({ ok: true, ...r }))
    .catch((e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
  return true;
});

// Exposed for tests.
if (typeof module !== 'undefined') module.exports = { filenameFor, extFor, isAllowed };
