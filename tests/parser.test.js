// Run with: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function load(files, extra = {}) {
  const ctx = vm.createContext({ URL, console, ...extra });
  for (const f of files) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: f });
  return ctx;
}

const ig = load(['src/lib/selectors.js', 'src/lib/parser.js', 'src/content/store.js', 'src/lib/api.js'], {
  document: { cookie: '' },
});
const { parser, store, sel, api } = ig.IGDL;

const cand = (name, w, h) => ({ url: `https://scontent.cdninstagram.com/v/t51/${name}?stp=dst-jpg_e35_s${w}x${h}&_nc_ht=x`, width: w, height: h });

// A REST v1 media/info style response with a mixed carousel.
const carouselResponse = {
  items: [{
    pk: 3300000000000000001, // precision-losing number on purpose; string id must win
    id: '3300000000000000001_42',
    code: 'C1a2B3c4D5e',
    taken_at: 1700000000,
    product_type: 'carousel_container',
    user: { pk: 42, username: 'alice', profile_pic_url: 'https://x/p.jpg' },
    carousel_media: [
      { id: '111_42', image_versions2: { candidates: [cand('a_n.jpg', 320, 400), cand('a_n.jpg', 1080, 1350)] } },
      {
        id: '222_42',
        image_versions2: { candidates: [cand('v_n.jpg', 640, 800)] },
        video_versions: [
          { url: 'https://scontent.cdninstagram.com/o1/v/t16/small.mp4', width: 480, height: 600 },
          { url: 'https://scontent.cdninstagram.com/o1/v/t16/big.mp4', width: 720, height: 900 },
        ],
      },
      { id: '333_42', image_versions2: { candidates: [cand('c_n.jpg', 1440, 1800)] } },
    ],
  }],
};

// A web GraphQL style reels_media response with a story reel and a highlight.
const storiesResponse = {
  data: {
    xdt_api__v1__feed__reels_media: {
      reels_media: [
        {
          id: '42',
          user: { username: 'alice', pk: '42' },
          items: [
            { id: '900_42', pk: '900', taken_at: 1700000100, product_type: 'story', image_versions2: { candidates: [cand('s1_n.jpg', 1080, 1920)] } },
            {
              id: '901_42', pk: '901', taken_at: 1700000200, product_type: 'story',
              image_versions2: { candidates: [cand('s2_n.jpg', 1080, 1920)] },
              video_versions: [{ url: 'https://scontent.cdninstagram.com/o1/v/t16/story.mp4', width: 720, height: 1280 }],
            },
          ],
        },
        {
          id: 'highlight:555',
          title: 'Trips',
          user: { username: 'alice' },
          items: [{ id: '700_42', image_versions2: { candidates: [cand('h_n.jpg', 1080, 1920)] } }],
        },
      ],
    },
  },
};

// Legacy GraphQL shape (shortcode_media with edge_sidecar_to_children).
const legacyResponse = {
  graphql: {
    shortcode_media: {
      id: '444', shortcode: 'LegacyCode1', taken_at_timestamp: 1600000000,
      owner: { username: 'bob' },
      display_url: 'https://scontent.cdninstagram.com/v/legacy_cover.jpg',
      edge_sidecar_to_children: {
        edges: [
          { node: { id: '445', display_resources: [{ src: 'https://scontent.cdninstagram.com/v/l1.jpg', config_width: 640, config_height: 640 }, { src: 'https://scontent.cdninstagram.com/v/l1.jpg', config_width: 1080, config_height: 1080 }] } },
          { node: { id: '446', is_video: true, video_url: 'https://scontent.cdninstagram.com/v/l2.mp4', display_url: 'https://scontent.cdninstagram.com/v/l2.jpg', dimensions: { width: 720, height: 720 } } },
        ],
      },
    },
  },
};

test('carousel: one entry per slide, largest image and video chosen', () => {
  const { items, users } = parser.extract(carouselResponse);
  assert.equal(items.length, 1);
  const it = items[0];
  assert.equal(it.id, '3300000000000000001');
  assert.equal(it.shortcode, 'C1a2B3c4D5e');
  assert.equal(it.username, 'alice');
  assert.equal(it.entries.length, 3);
  assert.deepEqual([...it.entries.map((e) => e.kind)], ['image', 'video', 'image']);
  assert.match(it.entries[0].url, /s1080x1350/);
  assert.match(it.entries[0].thumb, /s320x400/);
  assert.match(it.entries[1].url, /big\.mp4$/);
  assert.deepEqual([...it.entries.map((e) => e.index)], [1, 2, 3]);
  assert.ok(it.entries.every((e) => e.total === 3));
  assert.ok(it.entries[0].keys.includes('a_n.jpg'));
  assert.ok(users.some((u) => u.username === 'alice' && u.id === '42'));
});

test('stories and highlights become reels with story sources', () => {
  const { items, reels } = parser.extract(storiesResponse);
  assert.equal(reels.length, 2);
  assert.deepEqual([...reels[0].itemIds], ['900', '901']);
  assert.equal(reels[1].reelId, 'highlight:555');
  assert.equal(reels[1].title, 'Trips');
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.equal(byId['900'].source, 'story');
  assert.equal(byId['901'].entries[0].kind, 'video');
  assert.equal(byId['700'].source, 'highlight');
  assert.equal(byId['700'].username, 'alice');
  assert.equal(byId['700'].reelId, 'highlight:555');
});

test('legacy GraphQL sidecar is supported', () => {
  const { items } = parser.extract(legacyResponse);
  assert.equal(items.length, 1);
  const [a, b] = items[0].entries;
  assert.equal(items[0].username, 'bob');
  assert.equal(a.kind, 'image');
  assert.equal(a.width, 1080);
  assert.equal(b.kind, 'video');
  assert.match(b.url, /l2\.mp4$/);
});

test('store merges data and resolves shortcodes, reels and users', () => {
  store.ingest(parser.extract(carouselResponse));
  store.ingest(parser.extract(storiesResponse));
  assert.equal(store.getByShortcode('C1a2B3c4D5e').entries.length, 3);
  assert.equal(store.userIdFor('Alice'), '42');
  const reel = store.getReel('42');
  assert.equal(store.reelEntries(reel).length, 2);
  assert.ok(store.posts().every((p) => !p.reelId));
});

test('fileKey ignores size params so DOM <img> can be matched to entries', () => {
  assert.equal(parser.fileKey('https://scontent.cdninstagram.com/v/t51/abc_n.jpg?stp=s640x640'), 'abc_n.jpg');
  assert.equal(parser.fileKey('blob:https://www.instagram.com/123'), '');
});

test('shortcodeToId decodes Instagram shortcodes', () => {
  assert.equal(api.shortcodeToId('B'), '1');
  assert.equal(api.shortcodeToId('BA'), '64');
  assert.equal(api.shortcodeToId('_'), '63');
});

test('pageContext recognises Instagram URLs', () => {
  assert.deepEqual({ ...sel.pageContext('/p/C1a2B3c4D5e/') }, { type: 'post', shortcode: 'C1a2B3c4D5e' });
  assert.deepEqual({ ...sel.pageContext('/alice/p/C1a2B3c4D5e/') }, { type: 'post', shortcode: 'C1a2B3c4D5e' });
  assert.deepEqual({ ...sel.pageContext('/reels/DAbcdefghij/') }, { type: 'post', shortcode: 'DAbcdefghij' });
  assert.deepEqual({ ...sel.pageContext('/stories/alice/3300000000000000001/') }, { type: 'story', username: 'alice', mediaId: '3300000000000000001' });
  assert.deepEqual({ ...sel.pageContext('/stories/highlights/1789/') }, { type: 'highlight', reelId: 'highlight:1789' });
  assert.deepEqual({ ...sel.pageContext('/alice/') }, { type: 'profile', username: 'alice' });
  assert.equal(sel.pageContext('/explore/').type, 'feed');
  assert.equal(sel.pageContext('/reels/').type, 'feed');
  assert.equal(sel.pageContext('/').type, 'feed');
});

test('service worker builds safe filenames and rejects non-CDN URLs', () => {
  const sw = { module: { exports: {} } };
  const ctx = vm.createContext({ URL, console, setTimeout, module: sw.module, chrome: { runtime: { onMessage: { addListener() {} } } } });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/background/sw.js'), 'utf8'), ctx);
  const { filenameFor, isAllowed } = sw.module.exports;
  const settings = { folder: 'Instagram' };
  assert.equal(
    filenameFor({ url: 'https://scontent.cdninstagram.com/v/a_n.jpg?x=1', kind: 'image', username: 'alice', takenAt: 1700000000, shortcode: 'C1a2B3c4D5e', index: 2, total: 3, source: 'post' }, settings),
    'Instagram/alice/alice_2023-11-14_C1a2B3c4D5e_2.jpg'
  );
  assert.equal(
    filenameFor({ url: 'https://scontent.cdninstagram.com/o1/v/story.mp4', kind: 'video', username: 'a/../b', takenAt: 0, id: '900', index: 1, total: 1, source: 'story' }, settings),
    'Instagram/a_.._b/a_.._b_undated_story_900.mp4'
  );
  assert.ok(isAllowed({ url: 'https://scontent-lhr8-1.cdninstagram.com/v/x.jpg' }));
  assert.ok(isAllowed({ url: 'https://instagram.fxyz1-1.fna.fbcdn.net/v/x.jpg' }));
  assert.ok(!isAllowed({ url: 'https://evil.example.com/x.jpg' }));
  assert.ok(!isAllowed({ url: 'http://scontent.cdninstagram.com/x.jpg' }));
});
