// Run with: node --test tests/facebook.test.js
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

const fb = load(['src/lib/fbselectors.js', 'src/lib/fbparser.js', 'src/content/store.js', 'src/content/bridge.js']);
const { fbparser, fbsel, store, bridge } = fb.IGDL;
// Values made inside the vm sandbox belong to another realm; copy them for deepEqual.
const plain = (x) => JSON.parse(JSON.stringify(x));

const img = (name, w, h) => ({ uri: `https://scontent.xx.fbcdn.net/v/t39.30808-6/${name}?stp=dst-jpg_s${w}x${h}&_nc_cat=1`, width: w, height: h });
const vid = (name) => `https://video.xx.fbcdn.net/v/t42.1790-2/${name}?_nc_cat=1`;

// A feed story (Comet GraphQL) with a 3-photo album, one of which is only partially described.
const feedResponse = {
  data: {
    node: {
      __typename: 'Story',
      id: 'UzpfSTEwMDA6MTIz',
      creation_time: 1700000000,
      actors: [{ __typename: 'User', name: 'Jane Doe', id: '1000' }],
      attachments: [{
        styles: {
          attachment: {
            all_subattachments: {
              count: 3,
              nodes: [
                { media: { __typename: 'Photo', id: '5001', image: img('p1_n.jpg', 600, 400), viewer_image: img('p1_n.jpg', 2048, 1365) } },
                { media: { __typename: 'Photo', id: '5002', image: img('p2_n.jpg', 600, 600) } },
                { media: { __typename: 'Photo', id: '5003', image: img('p3_n.jpg', 600, 800), owner: { name: 'John Roe' } } },
              ],
            },
          },
        },
      }],
      comet_sections: { context_layout: { story: { profile_picture: { uri: 'https://scontent.xx.fbcdn.net/v/pp.jpg' } } } },
    },
  },
};

// A watch/reel video, first with only SD, later with HD through the newer delivery fields.
const videoSd = {
  data: { video: { __typename: 'Video', id: '7001', videoId: '7001', playable_url: vid('sd_n.mp4'), owner: { name: 'Cooking Page' }, publish_time: 1690000000 } },
};
const videoHd = {
  data: {
    video: {
      __typename: 'Video', id: '7001', original_width: 1280, original_height: 720,
      preferred_thumbnail: { image: { uri: 'https://scontent.xx.fbcdn.net/v/t15/thumb7001_n.jpg?stp=dst-jpg' } },
      videoDeliveryResponseFragment: {
        videoDeliveryResponseResult: {
          progressive_urls: [
            { progressive_url: vid('sd2_n.mp4'), failure_reason: null, metadata: { quality: 'SD' } },
            { progressive_url: vid('hd_n.mp4'), failure_reason: null, metadata: { quality: 'HD' } },
          ],
        },
      },
    },
  },
};

// A story bucket with a photo card and a video card (legacy delivery fields).
const storyResponse = {
  data: {
    bucket: {
      id: '9001',
      story_bucket_owner: { __typename: 'User', name: 'Sam Lee', id: '42' },
      unified_stories: {
        edges: [
          { node: { id: 'card1', attachments: [{ media: { __typename: 'Photo', id: '9101', image: img('s1_n.jpg', 1080, 1920) } }] } },
          {
            node: {
              id: 'card2',
              attachments: [{
                media: {
                  __typename: 'Video', id: '9102',
                  videoDeliveryLegacyFields: { browser_native_sd_url: vid('ssd_n.mp4'), browser_native_hd_url: vid('shd_n.mp4') },
                },
              }],
            },
          },
        ],
      },
    },
  },
};

test('feed album: one item per photo, largest image, owner and time from the post', () => {
  const { items, groups } = fbparser.extract(feedResponse);
  assert.deepEqual(plain(items.map((i) => i.id)), ['5001', '5002', '5003']);
  const [a, b, c] = items.map((i) => i.entries[0]);
  assert.equal(a.kind, 'image');
  assert.match(a.url, /s2048x1365/);
  assert.match(a.thumb, /s600x400/);
  assert.equal(a.username, 'Jane Doe');
  assert.equal(a.takenAt, 1700000000);
  assert.equal(a.site, 'facebook');
  assert.ok(a.keys.includes('p1_n.jpg'));
  assert.match(b.url, /p2_n\.jpg/);
  assert.equal(c.username, 'John Roe'); // the photo's own owner wins
  assert.equal(groups.length, 1);
  assert.deepEqual([...groups[0].itemIds], ['5001', '5002', '5003']);
  assert.ok(!items.some((i) => /pp\.jpg/.test(i.entries[0].url)), 'profile pictures are not media');
});

test('videos: HD beats SD, newer progressive_urls are understood', () => {
  const sd = fbparser.extract(videoSd).items[0].entries[0];
  assert.equal(sd.kind, 'video');
  assert.match(sd.url, /sd_n\.mp4/);
  assert.equal(sd.quality, 1);
  assert.equal(sd.username, 'Cooking Page');

  const hd = fbparser.extract(videoHd).items[0].entries[0];
  assert.match(hd.url, /hd_n\.mp4/);
  assert.equal(hd.quality, 2);
  assert.equal(hd.width, 1280);
  assert.ok(hd.keys.includes('thumb7001_n.jpg'));
});

test('story buckets become reels with story sources', () => {
  const { items, reels } = fbparser.extract(storyResponse);
  assert.equal(reels.length, 1);
  assert.equal(reels[0].reelId, 'story:9001');
  assert.equal(reels[0].username, 'Sam Lee');
  assert.deepEqual([...reels[0].itemIds], ['9101', '9102']);
  const v = items.find((i) => i.id === '9102').entries[0];
  assert.equal(v.source, 'story');
  assert.match(v.url, /shd_n\.mp4/);
});

test('store keeps the best Facebook video, merges names, groups and file keys', () => {
  store.ingest(fbparser.extract(videoHd));
  store.ingest(fbparser.extract(videoSd)); // arrives later with only SD: must not downgrade
  const e = store.getById('7001').entries[0];
  assert.match(e.url, /hd_n\.mp4/);
  assert.equal(store.getById('7001').username, 'Cooking Page');
  assert.equal(store.entryByKeys(['thumb7001_n.jpg']).url, e.url);

  store.ingest(fbparser.extract(feedResponse));
  assert.deepEqual(plain(store.groupIds('5002').sort()), ['5001', '5002', '5003']);
  assert.deepEqual(plain(store.groupIds('7001')), ['7001']);
  assert.equal(store.entryByKeys(['nope', 'p1_n.jpg']).id, '5001');

  store.ingest(fbparser.extract(storyResponse));
  assert.equal(store.reelEntries(store.getReel('story:9001')).length, 2);
});

test('bridge parses for(;;) prefixes and streamed multi-document responses', () => {
  assert.deepEqual(plain(bridge.parseText('for (;;);{"a":1}')), { a: 1 });
  assert.deepEqual(plain(bridge.parseText('{"a":1}\n{"b":2}\n')), [{ a: 1 }, { b: 2 }]);
  assert.equal(bridge.parseText('not json'), null);
});

test('URL detection for Facebook pages and links', () => {
  const ctx = (u) => ({ ...fbsel.pageContext(u) });
  assert.deepEqual(ctx('https://www.facebook.com/photo/?fbid=123456789&set=a.1'), { type: 'photo', id: '123456789' });
  assert.deepEqual(ctx('https://www.facebook.com/photo.php?fbid=123456789'), { type: 'photo', id: '123456789' });
  assert.deepEqual(ctx('https://www.facebook.com/jane/photos/a.111/123456789/'), { type: 'photo', id: '123456789' });
  assert.deepEqual(ctx('https://www.facebook.com/watch/?v=7001234'), { type: 'video', id: '7001234' });
  assert.deepEqual(ctx('https://www.facebook.com/reel/7001234'), { type: 'video', id: '7001234' });
  assert.deepEqual(ctx('https://www.facebook.com/cooking/videos/some-title/7001234/'), { type: 'video', id: '7001234' });
  assert.deepEqual(ctx('https://www.facebook.com/stories/9001/UzpfSVNDOjE=/'), { type: 'story', bucketId: '9001' });
  assert.equal(ctx('https://www.facebook.com/').type, 'feed');
  assert.equal(ctx('https://www.facebook.com/jane').type, 'feed');
  assert.deepEqual({ ...fbsel.mediaRefFromHref('/photo/?fbid=55555555&set=pcb.1') }, { kind: 'photo', id: '55555555' });
  assert.equal(fbsel.mediaRefFromHref('https://evil.example.com/watch/?v=7001234'), null);
});

test('service worker files Facebook media in its own folder', () => {
  const sw = { module: { exports: {} } };
  const ctx = vm.createContext({ URL, console, setTimeout, module: sw.module, chrome: { runtime: { onMessage: { addListener() {} } } } });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/background/sw.js'), 'utf8'), ctx);
  const { filenameFor, isAllowed } = sw.module.exports;
  const settings = { folder: 'Instagram', fbFolder: 'Facebook' };
  assert.equal(
    filenameFor({ url: vid('hd_n.mp4'), kind: 'video', username: 'Cooking Page', takenAt: 1690000000, id: '7001', index: 1, total: 1, source: 'post', site: 'facebook' }, settings),
    'Facebook/Cooking Page/Cooking Page_2023-07-22_video_7001.mp4'
  );
  assert.equal(
    filenameFor({ url: img('s1_n.jpg', 1, 1).uri, kind: 'image', username: 'Sam Lee', takenAt: 0, id: '9101', index: 1, total: 1, source: 'story', site: 'facebook' }, settings),
    'Facebook/Sam Lee/Sam Lee_undated_story_9101.jpg'
  );
  assert.ok(isAllowed({ url: vid('x.mp4') }));
});
