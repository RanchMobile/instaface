// Instagram content-script entry point (ISOLATED world). Feeds intercepted API data into the store,
// starts the overlay, and answers the toolbar popup.
(function (root) {
  'use strict';
  const IGDL = root.IGDL;
  const { parser, store, api, sel, overlay } = IGDL;

  IGDL.bridge.start({
    extract: parser.extract,
    embedded: /image_versions2|video_versions|display_url/,
    label: 'IG Media Saver',
  });

  // ------------------------------------------------------------------ popup API

  const groupOf = (it) => ({
    title: `@${it.username}${it.shortcode ? ' · ' + it.shortcode : ''}`,
    subtitle: it.source,
    entries: it.entries,
  });

  async function listForPopup(msg) {
    const ctx = sel.pageContext(location.pathname);
    const groups = [];
    let title = 'Media on this page';
    let note = null;

    if (ctx.type === 'post') {
      const it = await api.ensurePost(ctx.shortcode);
      if (it) {
        title = `${it.source === 'reel' ? 'Reel' : 'Post'} by @${it.username}`;
        groups.push(groupOf(it));
      }
    } else if (ctx.type === 'story' || (ctx.type === 'profile' && msg.loadStories)) {
      const reel = await api.ensureUserStories(ctx.username, { force: !!msg.loadStories });
      title = `Stories of @${ctx.username}`;
      const entries = store.reelEntries(reel);
      if (entries.length) groups.push({ title: `Stories · @${ctx.username}`, subtitle: 'story', entries });
      else note = `@${ctx.username} has no active stories.`;
      if (ctx.type === 'profile') {
        const posts = store.posts().filter((i) => i.username.toLowerCase() === ctx.username.toLowerCase());
        groups.push(...posts.map(groupOf));
      }
    } else if (ctx.type === 'highlight') {
      const reel = await api.ensureReel(ctx.reelId, { force: !!msg.loadStories });
      const entries = store.reelEntries(reel);
      title = reel && reel.title ? `Highlight “${reel.title}”` : 'Highlight';
      if (entries.length) groups.push({ title: `${title} · @${reel.username}`, subtitle: 'highlight', entries });
    } else if (ctx.type === 'profile') {
      title = `@${ctx.username}`;
      const posts = store.posts().filter((i) => i.username.toLowerCase() === ctx.username.toLowerCase());
      groups.push(...posts.map(groupOf));
      if (!posts.length) note = 'Scroll the profile or open posts to load them, or load this user’s stories.';
    } else {
      title = 'Posts loaded on this page';
      groups.push(...store.posts().slice(-200).map(groupOf));
      if (!groups.length) note = 'Scroll your feed to load posts, or open a post, reel or story.';
    }

    return {
      context: ctx,
      title,
      note,
      groups,
      canLoadStories: ctx.type === 'profile' || ctx.type === 'story' || ctx.type === 'highlight',
      preselect: ctx.type === 'post' || ctx.type === 'story' || ctx.type === 'highlight',
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'igdl:list') return false;
    listForPopup(msg)
      .then((r) => sendResponse({ ok: true, ...r }))
      .catch((e) => sendResponse({ ok: false, error: e && e.message ? e.message : String(e) }));
    return true; // async response
  });

  overlay.init();
})(globalThis);
