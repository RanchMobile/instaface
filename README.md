# IG & FB Media Saver (Edge extension)

Pick and download the photos and videos from Instagram **stories, highlights, feed posts, carousels and reels**, and from Facebook **posts, albums, photos, videos, reels and stories** — at the highest resolution each site serves.

## Install (unpacked)

1. Open `edge://extensions`.
2. Turn on **Developer mode** (left sidebar / bottom-left).
3. Click **Load unpacked** and choose this folder.
4. Reload any Instagram or Facebook tabs that were already open.

No build step: it's plain JavaScript (Manifest V3).

## Use it

**On the page**
- Every feed post gets two small buttons at the top-left of the photo:
  - **⬇** downloads the photo/video currently showing (the visible carousel slide).
  - **Download all** (stacked-pages icon) saves every photo and video in the post in one click.
  - **▦** opens a picker with every slide: tick the ones you want (or use *All / None / Photos / Videos*) and click **Download selected**.
- On a **story**, **highlight**, **reel** or **post page** the same two buttons float at the bottom-right of the window. In a story, ▦ lists every story in that user's reel and **Download all** saves the whole reel.

**On Facebook**
- Point at any photo or video and a small bar appears at its top-left corner:
  - **⬇** downloads that photo or video (HD when Facebook offers it).
  - **Download all** saves every photo and video in that post or album.
  - **▦** opens the picker for everything in the post.
- On a **photo, video, watch, reel or story** page the same buttons also float at the bottom-right of the window.
- A video's file is only known once Facebook has loaded its details. If ⬇ says it can't find the file, let the video play for a moment and try again.

**Toolbar popup** (click the extension icon)
- Shows a grid of everything relevant to the current page: the open post/reel, the current story reel, or every post loaded in your feed/profile so far.
- Filter by *All / Photos / Videos*, tick what you want, then **Download selected**.
- On a profile or story page, **Load all stories from this user** fetches their current stories.
- On Facebook it lists the open photo/video, the current story, or every photo and video loaded on the page so far (album photos are grouped).
- **Settings**: the folders inside Downloads (default `Instagram` and `Facebook`) and whether to ask where to save single files.

Files are saved as:

```
Downloads/Instagram/<username>/<username>_<YYYY-MM-DD>_<shortcode>_<slide>.jpg|mp4
Downloads/Instagram/<username>/<username>_<YYYY-MM-DD>_story_<id>.jpg|mp4
Downloads/Facebook/<name>/<name>_<YYYY-MM-DD>_photo_<id>.jpg | _video_<id>.mp4 | _story_<id>.jpg|mp4
```

## How it works

Instagram streams video through `blob:` URLs, so the `<video>` on the page can't be saved directly. Instead:

1. `src/page/hook.js` runs in the page and copies Instagram's own API responses (fetch/XHR) to the extension.
2. `src/lib/parser.js` pulls every image/video (best resolution) out of those responses into `src/content/store.js`.
3. If something isn't cached yet, `src/lib/api.js` asks Instagram's web API directly, using your logged-in session (`/api/v1/media/<id>/info/`, `/api/v1/feed/reels_media/`).
4. `src/background/sw.js` saves files with `chrome.downloads` — only from Instagram's CDN hosts.

On Facebook the same hook copies Facebook's GraphQL responses (`/api/graphql/`) and `src/lib/fbparser.js` reads photos (`__typename: "Photo"`) and videos (`browser_native_hd_url`, `playable_url_quality_hd`, `progressive_urls`, …) out of them and out of the JSON embedded in the page. Facebook plays videos from `blob:` URLs too, so to tell which video a `<video>` element is, `hook.js` also reads the element's React props (`videoID`, `hdSrc`, …) when the content script asks. Facebook has no simple fallback API, so only media the page has loaded can be downloaded; photos can always fall back to the largest `<img>` on the page.

Nothing is sent anywhere else; the extension only sees what your account can already see.

## When Instagram changes

Instagram changes its markup often. All DOM selectors and URL patterns are in **`src/lib/selectors.js`** (Facebook: **`src/lib/fbselectors.js`**) — start there if buttons stop appearing or the wrong item is detected. If Facebook renames the fields that carry video URLs, update `videoSources()` in `src/lib/fbparser.js` and the key lists in `src/page/hook.js`. If the ⬇ button can't tell which slide is showing, it falls back to opening the picker.

## Tests

```
node --test tests/parser.test.js tests/facebook.test.js
```

`facebook.test.js` covers the Facebook parser (albums, HD/SD videos, stories), the store merging, URL detection and Facebook file names. `parser.test.js` covers the response parser (REST, web GraphQL, legacy GraphQL, carousels, stories, highlights), the store, shortcode decoding, URL detection, and filename/host rules.

## Please be respectful

This is for saving content for personal use. Respect creators' rights and Instagram's and Facebook's terms; don't redistribute other people's media without permission.
