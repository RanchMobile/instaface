// End-to-end check of the extension in a real Chromium/Chrome, with instagram.com and facebook.com
// served from fixtures (no login or network needed for the pages themselves).
//   npm install && npx playwright-core install chromium && npm run test:chrome
// Set CHROME_PATH to use a specific Chrome/Chromium binary instead.
// Note: downloads are really sent to the CDN, which rejects the fake test URLs (403); the test
// checks the URL and filename the extension asks Chrome to download.
const { chromium } = require('playwright-core');
const path = require('path');
const fs = require('fs');
const EXT = process.argv[2] || path.join(__dirname, '..', '..');
const PNG = fs.readFileSync(path.join(EXT, 'icons/icon128.png'));
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };

const fbImg = (n, w, h) => `https://scontent.xx.fbcdn.net/v/t39.30808-6/${n}?stp=dst-jpg_s${w}x${h}`;
const fbEmbedded = { require: [[ 'x', { __bbox: { result: { data: { node: {
  __typename: 'Story', id: 'S1', creation_time: 1700000000, actors: [{ name: 'Jane Doe' }],
  attachments: [{ styles: { attachment: { all_subattachments: { nodes: [
    { media: { __typename: 'Photo', id: '5001', image: { uri: fbImg('p1_n.jpg', 600, 400), width: 600, height: 400 }, viewer_image: { uri: fbImg('p1_n.jpg', 2048, 1365), width: 2048, height: 1365 } } },
    { media: { __typename: 'Photo', id: '5002', image: { uri: fbImg('p2_n.jpg', 600, 600), width: 600, height: 600 } } },
  ] } } } }],
} } } } }]] };
const fbGraphql = { data: { video: { __typename: 'Video', id: '7001', owner: { name: 'Cooking Page' },
  browser_native_hd_url: 'https://video.xx.fbcdn.net/v/t42/hd_n.mp4', browser_native_sd_url: 'https://video.xx.fbcdn.net/v/t42/sd_n.mp4' } } };

const fbHtml = `<!doctype html><html><head><script type="application/json" data-sjs>${JSON.stringify(fbEmbedded)}</script></head>
<body><div role="main"><div aria-posinset="1" style="width:700px">
  <a href="/photo/?fbid=5001"><img id="p1" src="${fbImg('p1_n.jpg', 600, 400)}" width="600" height="400"></a>
  <a href="/photo/?fbid=5002"><img src="${fbImg('p2_n.jpg', 600, 600)}" width="300" height="300"></a>
</div></div>
<script>setTimeout(() => { const x = new XMLHttpRequest(); x.open('POST', '/api/graphql/'); x.send('q'); }, 300);</script>
</body></html>`;

const igCand = (n, w, h) => ({ url: `https://scontent.cdninstagram.com/v/t51/${n}?stp=s${w}x${h}`, width: w, height: h });
const igData = { items: [{ id: '3300000000000000001_42', code: 'C1a2B3c4D5e', taken_at: 1700000000, user: { pk: '42', username: 'alice', profile_pic_url: 'x' },
  carousel_media: [
    { id: '111_42', image_versions2: { candidates: [igCand('a_n.jpg', 1080, 1350)] } },
    { id: '222_42', image_versions2: { candidates: [igCand('b_n.jpg', 1080, 1350)] } },
  ] }] };
const igHtml = `<!doctype html><html><head><script type="application/json">${JSON.stringify(igData)}</script></head>
<body><main><article><a href="/p/C1a2B3c4D5e/"><time>now</time></a>
<img src="${igCand('a_n.jpg', 640, 800).url}" width="400" height="500"></article></main></body></html>`;

(async () => {
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(require('os').tmpdir(), 'mediasaver-e2e-')), {
    headless: false, executablePath: process.env.CHROME_PATH || undefined,
    args: ['--headless=new', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  const errors = [];
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === 'www.facebook.com' && u.pathname === '/api/graphql/') return route.fulfill({ contentType: 'application/json', body: 'for (;;);' + JSON.stringify(fbGraphql) });
    if (u.hostname === 'www.facebook.com') return route.fulfill({ contentType: 'text/html', body: fbHtml });
    if (u.hostname === 'www.instagram.com') return route.fulfill({ contentType: 'text/html', body: igHtml });
    if (/fbcdn\.net|cdninstagram\.com/.test(u.hostname)) return route.fulfill({ contentType: 'image/png', body: PNG });
    return route.continue();
  });

  let sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 10000 });
  check('service worker starts in Chromium', !!sw, sw.url());
  const extId = new URL(sw.url()).host;
  // Playwright renames downloaded files, so record the filename the extension asks Chrome for.
  await sw.evaluate(() => {
    self.__calls = [];
    const orig = chrome.downloads.download.bind(chrome.downloads);
    chrome.downloads.download = (o) => { self.__calls.push(o); return orig(o); };
  });
  const calls = () => sw.evaluate(() => self.__calls);
  const version = ctx.browser() ? ctx.browser().version() : (await (await ctx.newPage()).evaluate(() => navigator.userAgent)).match(/Chrome\/[\d.]+/)[0];
  console.log('      browser:', version);

  // ---------------- Facebook
  const fb = await ctx.newPage();
  fb.on('pageerror', (e) => errors.push('fb: ' + e.message));
  await fb.goto('https://www.facebook.com/');
  await fb.waitForTimeout(1200);
  check('page hook runs in MAIN world on facebook.com', await fb.evaluate(() => window.__igdlHooked === true));

  const list = await sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://www.facebook.com/*' });
    return chrome.tabs.sendMessage(tab.id, { type: 'igdl:list' });
  });
  const ids = (list.groups || []).flatMap((g) => g.entries.map((e) => e.id));
  check('Facebook: embedded JSON album parsed', ids.includes('5001') && ids.includes('5002'), JSON.stringify(ids));
  check('Facebook: intercepted GraphQL (XHR) video parsed in HD', (list.groups || []).some((g) => g.entries.some((e) => e.id === '7001' && /hd_n/.test(e.url))));
  check('Facebook: album photos grouped together', (list.groups || []).some((g) => g.entries.length === 2));

  const box = await fb.locator('#p1').boundingBox();
  await fb.mouse.move(box.x + 100, box.y + 100);
  await fb.mouse.move(box.x + 120, box.y + 110);
  await fb.waitForTimeout(300);
  const hover = fb.locator('.igdl-bar--hover');
  check('Facebook: hover download bar appears over a photo', await hover.isVisible());

  await hover.locator('button').first().click();
  await fb.waitForTimeout(1000);
  const fbDl = (await calls()).find((d) => /p1_n\.jpg/.test(d.url));
  check('Facebook: ⬇ starts a download of the full-size photo', !!fbDl && /s2048x1365/.test(fbDl.url), fbDl && fbDl.filename);
  check('Facebook: saved under Facebook/<name>/', !!fbDl && /Facebook[\\/]Jane Doe[\\/]Jane Doe_2023-11-14_photo_5001/.test(fbDl.filename));

  // ---------------- Instagram
  const ig = await ctx.newPage();
  ig.on('pageerror', (e) => errors.push('ig: ' + e.message));
  await ig.goto('https://www.instagram.com/');
  await ig.waitForTimeout(1200);
  check('page hook runs in MAIN world on instagram.com', await ig.evaluate(() => window.__igdlHooked === true));
  check('Instagram: download buttons added to the post', await ig.locator('article > .igdl-bar').count() === 1);
  await ig.locator('article > .igdl-bar button').nth(1).click(); // download all
  await ig.waitForTimeout(1500);
  const igDls = (await calls()).filter((d) => /cdninstagram/.test(d.url));
  check('Instagram: "download all" saves both carousel slides', igDls.length === 2 && igDls.every((d) => /^Instagram\/alice\/alice_2023-11-14_C1a2B3c4D5e_[12]\.jpg$/.test(d.filename)), igDls.map((d) => d.filename).join(', '));
  const done = (await sw.evaluate(() => chrome.downloads.search({}))).filter((d) => d.state === 'complete').length;
  const states = await sw.evaluate(() => chrome.downloads.search({}));
  check('Chrome sent every download to the CDN', states.length === 3 && states.every((d) => d.state === 'complete' || d.error === 'SERVER_FORBIDDEN'), states.map((d) => d.state + (d.error ? ':' + d.error : '')).join(', '));

  // ---------------- Popup
  const pop = await ctx.newPage();
  pop.on('pageerror', (e) => errors.push('popup: ' + e.message));
  await pop.goto(`chrome-extension://${extId}/popup/popup.html`);
  await pop.waitForTimeout(500);
  check('popup opens and shows both folder settings', await pop.locator('#folder').count() === 1 && await pop.inputValue('#fbFolder') === 'Facebook');

  check('no JavaScript errors in pages or popup', errors.length === 0, errors.join(' | '));
  await ctx.close();
  const failed = results.filter((r) => !r).length;
  console.log(failed ? `\n${failed} check(s) failed` : `\nAll ${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
