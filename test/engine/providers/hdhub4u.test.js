import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { answer } from '../helpers.js';
import { scrapeHdHub4uListing, scrapeHdHub4uPost, searchHdHub4u } from '../../../engine/providers/hdhub4u.js';

const MOVIE_URL = 'https://new10.hdhub4u.cl/wrong-turn-2003-hindi-bluray-full-movie/';
// Live pages (2026-10-31): a movie, a series that links TMDB instead of IMDb, and listing page 2;
// and the search API's answer for "mirzapur". Live pages (2026-11-02): a 2022 post whose buttons lead
// to sugarke.com, a post with the site's promo and genre links, a 2019 post with links in paragraphs.
const fixture = (name) => readFileSync(new URL(`../../fixtures/hdhub4u-${name}.html`, import.meta.url), 'utf8');
const hostnamesOf = (links) => links.map(({ url }) => new URL(url).hostname);
const linksOf = (sections) => sections.flatMap(({ lines }) => lines.flatMap(({ links }) => links));

describe('scrapeHdHub4uPost', () => {
  it('reads a movie post: title, year, IMDb id, poster and publication date', async () => {
    const { post } = await scrapeHdHub4uPost(MOVIE_URL, answer(fixture('movie')));

    assert.deepEqual(post, {
      provider: 'hdhub4u',
      url: MOVIE_URL,
      title: 'Wrong Turn (2003) BluRay [Hindi (DD5.1) & English] 1080p 720p & 480p Dual Audio [x264] | Full Movie',
      year: 2003,
      imdbId: 'tt0295700',
      posterUrl: 'https://imgshare.info/images/2026/08/19/Wrong-Turn-2003.jpg',
      publishedAt: '2026-08-19T04:16:42.000Z',
    });
  });

  it('groups the download buttons as the page does: a heading with buttons is a line', async () => {
    // Left out: the promo in the first paragraph, "[How To Download]", WhatsApp, IMDb's rating.
    const { sections } = await scrapeHdHub4uPost(MOVIE_URL, answer(fixture('movie')));

    assert.deepEqual(sections.map(({ title }) => title), [': DOWNLOAD LINKS :']);
    assert.deepEqual(hostnamesOf(linksOf(sections)), ['greenmotors.club', 'greenmotors.club', 'greenmotors.club', 'hubdrive.bar', 'greenmotors.club']);
  });

  it('titles a button alone in its heading with its own text, as its label', async () => {
    const { sections } = await scrapeHdHub4uPost(MOVIE_URL, answer(fixture('movie')));

    assert.deepEqual(sections[0].lines.map(({ title, links }) => [title, links.map(({ label }) => label)]), [
      ['480p⚡[320MB]', ['480p⚡[320MB]']], ['720p x264 [850MB]', ['720p x264 [850MB]']],
      ['1080p x264 [1.7GB]', ['1080p x264 [1.7GB]']], ['1080p BluRay [20.42GB]', ['1080p BluRay [20.42GB]']],
      ['Watch Online', ['Watch Online']],
    ]);
  });

  it('makes each heading without links the title of the lines under it: an episode is a section', async () => {
    // The series' ": Single Episode x264 Links :" has no line of its own: its episodes do.
    const { sections } = await scrapeHdHub4uPost(MOVIE_URL, answer(fixture('series')));

    assert.deepEqual(sections.map(({ title }) => title), [': DOWNLOAD LINKS :', 'EPiSODE 1', 'EPiSODE 2', 'EPiSODE 3']);
    assert.deepEqual(sections[1].lines.map(({ title, links }) => [title, links.map(({ label }) => label)]), [
      ['720p', ['Drive', 'Instant', 'WATCH']],
      ['1080p', ['Drive', 'Instant']],
    ]);
  });

  it('gives a button to a host the engine does not know, as any other', async () => {
    // Main Te Bapu (2022), live 2026-11-02: every button leads to sugarke.com. The last line's
    // separators are inside its buttons' text, and stay in their labels.
    const { sections } = await scrapeHdHub4uPost(MOVIE_URL, answer(fixture('sugarke')));

    assert.deepEqual(sections[0].lines.map(({ title, links }) => [title, links.map(({ label }) => label)]), [
      ['480p [300MB]', ['Instant', 'HubDrive', 'GDTOT']],
      ['720p [1GB]', ['Instant', 'HubDrive', 'GDTOT']],
      ['1080p [1.97GB]', ['Instant', '|HubDrive', '|GDTOT']],
    ]);
    assert.deepEqual(new Set(hostnamesOf(linksOf(sections))), new Set(['sugarke.com']));
  });

  it('leaves out the site\'s promo, its genres and the screenshots, which GreenMotors leads to', async () => {
    // Beirut (2018), live 2026-11-02: "HDHub4u" in the first paragraph (the site's home page),
    // "Genre: Action | Crime" (a category page), the screenshots (images), then four buttons.
    const { sections } = await scrapeHdHub4uPost(MOVIE_URL, answer(fixture('promo')));

    assert.deepEqual(linksOf(sections).map(({ label }) => label), ['480p Links [350MB]', '720p Links [1GB]', '1080p Links [1.9GB]', '1080p Links [Untouch]']);
  });

  it('reads an old post\'s servers, each a paragraph of its own, under its headings', async () => {
    // Drive (2011), posted in 2019, live 2026-11-02: its servers (9xplay, Openload, ClickNupload,
    // ...) are links alone in their paragraphs, to hosts the engine does not know.
    const { sections } = await scrapeHdHub4uPost(MOVIE_URL, answer(fixture('prose')));

    assert.deepEqual(sections.map(({ title, lines }) => [title, lines.map(({ title: line, links }) => [line, links.map(({ label }) => label)])]), [
      ['Watch Online', [['9xplay', ['9xplay']], ['Openload.co', ['Openload.co']], ['LINKSTAKER HIGH SPEED', ['LINKSTAKER HIGH SPEED']]]],
      ['Download Links', [
        ['Torrent Link', ['Torrent Link']], ['LINKSTAKER DIRECT FAST', ['LINKSTAKER DIRECT FAST']], ['Indishare.me', ['Indishare.me']],
        ['ClickNupload', ['ClickNupload']], ['uploadBaz', ['uploadBaz']], ['Openload', ['Openload']], ['More Download Links', ['More Download Links']],
      ]],
    ]);
  });

  it('leaves out a link in a heading to the site on any domain, and an image; gives one that is no web URL as it is', async () => {
    const page = `<h1 class="page-title"><span class="material-text">Show</span></h1><main class="page-body">
      <h2><a href="/how-to-download/">[How To Download]</a></h2>
      <h4><a href="https://hdhub4u.gratis/show-season-1/">DOWNLOAD S01 HERE</a></h4>
      <h3><a href="https://greenmotors.club/?id=1"><img src="https://extraimage.net/a.jpg"></a></h3>
      <h3><a href="hhttps://hubdrive.bar/file/1">720p</a></h3>
      <h3><a href="https://streamwire.net/e/a">Watch Online</a></h3></main>`;

    const { sections } = await scrapeHdHub4uPost(MOVIE_URL, answer(page));

    assert.deepEqual(sections, [{
      title: null,
      // A typo or a magnet is the page's link all the same: identify tells a consumer it opens nothing.
      lines: [
        { title: '720p', links: [{ url: 'hhttps://hubdrive.bar/file/1', label: '720p' }], file: null, tags: [] },
        { title: 'Watch Online', links: [{ url: 'https://streamwire.net/e/a', label: 'Watch Online' }], file: null, tags: [] },
      ],
      tab: null,
      tags: [],
      episodes: false,
    }]);
  });

  it('titles no line of buttons only, and starts no section at a heading with links but no button, or empty', async () => {
    // Shapes of live posts (2026-10-31): an episode's line right under the ": DOWNLOAD LINKS :" box,
    // a movie's players, a heading of screenshots, an empty heading, and a link in the post's prose.
    const page = `<h1 class="page-title"><span class="material-text">Show</span></h1><main class="page-body">
      <h2>: DOWNLOAD LINKS :</h2><h3><a href="https://greenmotors.club/?id=1">EPiSODE 1</a> | <a href="https://hubstream.art/#a">WATCH</a></h3>
      <h3><a href="https://greenmotors.club/?id=3"><img src="https://extraimage.net/a.jpg"></a></h3><h4> </h4>
      <hr><h4><a href="https://hdstream4u.com/file/b">WATCH</a> | <a href="https://hubstream.art/#c">PLAYER-2</a></h4>
      <p>Download Show in Hindi <a href="https://greenmotors.club/?id=2">HDHub4u</a></p></main>`;

    const { sections } = await scrapeHdHub4uPost(MOVIE_URL, answer(page));

    assert.deepEqual(sections.map(({ title, lines }) => [title, lines.map((line) => [line.title, line.links.map(({ label }) => label)])]), [
      [': DOWNLOAD LINKS :', [[null, ['EPiSODE 1', 'WATCH']], [null, ['WATCH', 'PLAYER-2']]]],
    ]);
  });

  it('titles a section by a paragraph set apart as a heading: all bold, alone between two rules', async () => {
    // India's Got Latent S02 (live, 2026-11-03): "| BONUS EPiSODES |" is a bold paragraph between
    // rules, over the bonus episodes' lines. A storyline between rules is not bold, and a bold note
    // between two lines has no rules: neither titles anything.
    const page = `<h1 class="page-title"><span class="material-text">Show</span></h1><main class="page-body">
      <h2>: DOWNLOAD LINKS :</h2><h3><a href="https://greenmotors.club/?id=1">EPiSODE 1</a> | <a href="https://hubstream.art/#a">WATCH</a></h3>
      <p><strong>Audio issue Fixed ✔️</strong></p>
      <h3><a href="https://greenmotors.club/?id=2">EPiSODE 2</a></h3>
      <hr><p><span><strong>| BONUS <strong>EPiSODES</strong> |</strong></span></p><hr>
      <h3><a href="https://greenmotors.club/?id=3">BONUS EP 1</a> | <a href="https://hubstream.art/#b">WATCH</a></h3>
      <hr><p>Storyline : a writer, caught in an imagination</p><hr>
      <h3><a href="https://greenmotors.club/?id=4">BONUS EP 2</a></h3></main>`;

    const { sections } = await scrapeHdHub4uPost(MOVIE_URL, answer(page));

    assert.deepEqual(sections.map(({ title, lines }) => [title, lines.map((line) => line.links[0].label)]), [
      [': DOWNLOAD LINKS :', ['EPiSODE 1', 'EPiSODE 2']],
      ['| BONUS EPiSODES |', ['BONUS EP 1', 'BONUS EP 2']],
    ]);
  });

  it('names a player that is only its number as the player before it', async () => {
    // The Great Indian Kapil Show S05 (live, 2026-11-01): "EPiSODE 1 | WATCH-1 | 2". A number that
    // follows no player keeps its text.
    const page = `<h1 class="page-title"><span class="material-text">Show</span></h1><main class="page-body">
      <h3><a href="https://greenmotors.club/?id=1">EPiSODE 1</a> | <a href="https://vidaraa.cc/e/a">WATCH-1</a> | <a href="https://hdstream4u.com/file/b"><span>2</span></a></h3>
      <h3><a href="https://greenmotors.club/?id=2">EPiSODE 2</a> | <a href="https://hdstream4u.com/file/c">2</a></h3></main>`;

    const { sections } = await scrapeHdHub4uPost(MOVIE_URL, answer(page));

    assert.deepEqual(linksOf(sections).map(({ label }) => label), ['EPiSODE 1', 'WATCH-1', 'WATCH-2', 'EPiSODE 2', '2']);
  });

  it('reads a horizontal flex row of headings as one line, without splitting on separator headings', async () => {
    // Dark S01 (live, 2026-12-09): each episode is a flex div of sibling headings ("EPiSODE 1",
    // "|", "WATCH-1", "|", "PLYR-2").
    const page = `<h1 class="page-title"><span class="material-text">Show</span></h1><main class="page-body">
      <h2>: DOWNLOAD LINKS :</h2>
      <div style="display: flex; justify-content: center; gap: 5px;">
        <h3><a href="https://greenmotors.club/?id=1">EPiSODE 1</a></h3><h3>|</h3>
        <h4><a href="https://hdplay4u.tv/e/1">WATCH-1</a></h4><h3>|</h3>
        <h4><a href="https://hdstream4u.com/file/1">2</a></h4>
      </div><hr>
      <div style="display: flex;">
        <h4>720p –</h4><h4><a href="https://hubdrive.bar/file/1">Drive</a></h4><h4>|</h4><h4><a href="https://hubcdn.wiki/file/1">Instant</a></h4>
      </div></main>`;

    const { sections } = await scrapeHdHub4uPost(MOVIE_URL, answer(page));

    assert.deepEqual(sections.map(({ title, lines }) => [title, lines.map((line) => [line.title, line.links.map(({ label }) => label)])]), [
      [': DOWNLOAD LINKS :', [
        [null, ['EPiSODE 1', 'WATCH-1', 'WATCH-2']],
        ['720p', ['Drive', 'Instant']],
      ]],
    ]);
  });

  it('reads headings inside column or container flex divs separately', async () => {
    const page = `<h1 class="page-title"><span class="material-text">Show</span></h1><main class="page-body">
      <div style="display: flex;"><p>Note</p></div>
      <div style="display: flex;"><h2>EPiSODE 1</h2></div>
      <div style="display: flex; flex-direction: column;">
        <h3><a href="https://greenmotors.club/?id=1">720p</a></h3>
        <h3><a href="https://greenmotors.club/?id=2">1080p</a></h3>
      </div>
      <div style="display: flex;"><div><h3><a href="https://greenmotors.club/?id=3">4K</a></h3></div></div></main>`;

    const { sections } = await scrapeHdHub4uPost(MOVIE_URL, answer(page));

    assert.deepEqual(sections.map(({ title, lines }) => [title, lines.map((line) => line.title)]), [
      ['EPiSODE 1', ['720p', '1080p', '4K']],
    ]);
  });

  it('has no year and no IMDb id for a series that links TMDB in IMDb\'s box', async () => {
    const { post, sections } = await scrapeHdHub4uPost('https://new10.hdhub4u.cl/s/', answer(fixture('series')));

    assert.equal(post.year, null);
    assert.equal(post.imdbId, null);
    assert.equal(post.publishedAt, '2026-10-31T08:32:59.000Z');
    assert.equal(linksOf(sections).length, 21);
  });

  it('reads the JSON-LD past a script that is not JSON', async () => {
    const page = `<script type="application/ld+json">{"@type": "BlogPosting",}</script>
      <script type="application/ld+json">{"@type": "BlogPosting", "datePublished": "2026-10-31T08:32:59+00:00"}</script>
      <h1 class="page-title"><span class="material-text">Show</span></h1><main class="page-body"></main>`;

    const { post } = await scrapeHdHub4uPost(MOVIE_URL, answer(page));

    assert.equal(post.publishedAt, '2026-10-31T08:32:59.000Z');
  });

  it('states no publication time for a date that is none', async () => {
    const page = `<script type="application/ld+json">{"@type": "BlogPosting", "datePublished": "yesterday"}</script>
      <h1 class="page-title"><span class="material-text">Show</span></h1><main class="page-body"></main>`;

    const { post } = await scrapeHdHub4uPost(MOVIE_URL, answer(page));

    assert.equal(post.publishedAt, null);
  });

  it('is unrecognized for a page without the post\'s title', async () => {
    const page = '<html><title>Just a moment...</title><body>Checking your browser</body></html>';
    await assert.rejects(scrapeHdHub4uPost(MOVIE_URL, answer(page)), { code: 'unrecognized', url: MOVIE_URL });
  });

  it('is notFound when HDHub4u answers HTTP 404, as it does for a missing post', async () => {
    await assert.rejects(scrapeHdHub4uPost(MOVIE_URL, answer('Page not found', { status: 404 })), { code: 'notFound' });
  });
});

describe('scrapeHdHub4uListing', () => {
  it('gives the cards of the grid, in page order: URL, title and poster', async () => {
    const { posts } = await scrapeHdHub4uListing('https://new10.hdhub4u.cl/page/2/', answer(fixture('listing')));

    assert.equal(posts.length, 15);
    assert.deepEqual(posts[0], {
      url: 'https://new10.hdhub4u.cl/dont-trouble-the-trouble-2026-webrip-hindi-full-movie/',
      title: 'Don’t Trouble the Trouble (2026) WEB-DL [Hindi (DD5.1) & Telugu] 4K 1080p 720p & 480p Dual Audio [x264/HEVC] | Full Movie',
      posterUrl: 'https://image.tmdb.org/t/p/w342/A0uqqpeLhGfOsW6muky7xvLd8Qf.jpg',
    });
    assert.equal(posts.at(-1).url, 'https://new10.hdhub4u.cl/ali-g-who-iz-i-2026-webrip-hindi-full-movie/');
  });

  it('tells whether a next page follows, by the next link of the pagination', async () => {
    assert.equal((await scrapeHdHub4uListing('https://new10.hdhub4u.cl/page/2/', answer(fixture('listing')))).hasNextPage, true);
    // The last page (live, 2026-10-31: 971) links the previous page, and no next one.
    const last = '<ul class="recent-movies"><li><figcaption><a href="/a/"><p>A</p></a></figcaption></li></ul>'
      + '<ul class="pagination"><li><a class="prev page-numbers" href="/page/970/">Previous</a></li><li><span aria-current="page" class="page-numbers current">971</span></li></ul>';
    assert.equal((await scrapeHdHub4uListing('https://new10.hdhub4u.cl/page/971/', answer(last))).hasNextPage, false);
  });

  it("leaves out a card without its post's link", async () => {
    const page = '<ul class="recent-movies"><li><figcaption><a href="/a/"><p>A</p></a></figcaption></li><li><figcaption><p>Ad</p></figcaption></li></ul>';
    const { posts } = await scrapeHdHub4uListing('https://new10.hdhub4u.cl/page/2/', answer(page));
    assert.deepEqual(posts.map(({ url }) => url), ['https://new10.hdhub4u.cl/a/']);
  });

  it('is unrecognized for a page without posts', async () => {
    const url = 'https://new10.hdhub4u.cl/page/2/';
    await assert.rejects(scrapeHdHub4uListing(url, answer('<ul class="category-links"><a href="/category/x/">X</a></ul>')), { code: 'unrecognized', url });
  });
});

describe('searchHdHub4u', () => {
  const SITE = 'https://new10.hdhub4u.cl';
  const searchAnswer = readFileSync(new URL('../../fixtures/hdhub4u-search.json', import.meta.url), 'utf8');
  // A fake API: it answers with `body` and records the requests.
  const api = (body) => {
    const requests = [];
    return { requests, fetch: async (url, init) => { requests.push({ url: new URL(url), init }); return new Response(body); } };
  };

  it('gives the cards of the matching posts, as the search page shows them', async () => {
    const { posts, hasNextPage } = await searchHdHub4u(SITE, 'mirzapur', 1, api(searchAnswer));

    assert.equal(posts.length, 6);
    assert.deepEqual(posts[0], {
      url: 'https://new10.hdhub4u.cl/mirzapur-the-movie-2026-ds4k-webrip-hindi-full-movie/',
      title: 'Mirzapur: The Movie (2026) DS4K EXTENDED WEB-DL [Hindi DD5.1] 4K 1080p 720p & 480p [x264/10Bit-HEVC] | Full Movie',
      posterUrl: 'https://image.tmdb.org/t/p/w500/nIre9WOH2oa5I6tJxUhovNIupWD.jpg',
    });
    assert.equal(hasNextPage, false);
  });

  it('gives every post on the site\'s domain, as the search page links it', async () => {
    // The answer keeps the domain each post was published on: 5 of its 6 are on new2.hdhub4u.free.
    const { posts } = await searchHdHub4u(SITE, 'mirzapur', 1, api(searchAnswer));

    assert.deepEqual(new Set(posts.map(({ url }) => new URL(url).origin)), new Set([SITE]));
    assert.equal(posts[1].url, 'https://new10.hdhub4u.cl/mirzapur-the-movie-2026-hindi-telugu-orgs-v2-hdtc-full-movie/');
  });

  it('asks the API as the search page does, with the site as Referer', async () => {
    const options = api(searchAnswer);

    await searchHdHub4u(SITE, 'the boys', 2, options);

    const [{ url, init }] = options.requests;
    assert.equal(url.origin + url.pathname, 'https://search.pingora.fyi/collections/post/documents/search');
    assert.deepEqual([url.searchParams.get('q'), url.searchParams.get('page'), url.searchParams.get('limit')], ['the boys', '2', '15']);
    assert.equal(init.headers.Referer, 'https://new10.hdhub4u.cl/');
  });

  it('tells whether a next page follows, by how many posts match', async () => {
    const answerOf = (found, hits) => JSON.stringify({ found, page: 1, hits: Array.from({ length: hits }, () => ({ document: { permalink: `${SITE}/a/`, post_title: 'A' } })) });
    // 176 posts are 12 pages of 15: 11 full ones, and 11 posts on page 12.
    assert.equal((await searchHdHub4u(SITE, 'love', 11, api(answerOf(176, 15)))).hasNextPage, true);
    assert.equal((await searchHdHub4u(SITE, 'love', 12, api(answerOf(176, 11)))).hasNextPage, false);
    assert.equal((await searchHdHub4u(SITE, 'love', 12, api(answerOf(180, 15)))).hasNextPage, false);
  });

  it('resolves root-relative permalinks onto the site\'s domain', async () => {
    const hits = JSON.stringify({
      found: 1,
      page: 1,
      hits: [{ document: { permalink: '/king-kong-2005-hindi-bluray-full-movie/', post_title: 'King Kong (2005)', post_thumbnail: null } }],
    });
    const { posts } = await searchHdHub4u(SITE, 'king', 1, api(hits));

    assert.deepEqual(posts, [{
      url: `${SITE}/king-kong-2005-hindi-bluray-full-movie/`,
      title: 'King Kong (2005)',
      posterUrl: null,
    }]);
  });

  it('keeps a post on the site\'s domain for a permalink whose path starts with "//"', async () => {
    for (const permalink of ['https://new2.hdhub4u.free//127.0.0.1/a/', '//127.0.0.1/a/']) {
      const hits = JSON.stringify({ found: 1, page: 1, hits: [{ document: { permalink, post_title: 'A' } }] });
      const { posts: [post] } = await searchHdHub4u(SITE, 'love', 1, api(hits));
      assert.equal(new URL(post.url).origin, new URL(SITE).origin, permalink);
    }
  });

  it('gives no posts when nothing matches, and is notFound for a page after the last', async () => {
    const none = JSON.stringify({ found: 0, page: 1, hits: [] });
    assert.deepEqual(await searchHdHub4u(SITE, 'zzzqqqxxx', 1, api(none)), { posts: [], hasNextPage: false });
    await assert.rejects(searchHdHub4u(SITE, 'love', 99, api(JSON.stringify({ found: 176, page: 99, hits: [] }))), {
      code: 'notFound',
      message: 'HDHub4u says page 99 does not exist (its last is 12)',
    });
  });

  it('is unrecognized for an answer without its hits', async () => {
    await assert.rejects(searchHdHub4u(SITE, 'love', 1, api('{"message":"Forbidden"}')), { code: 'unrecognized' });
  });

  it('is unrecognized for a hit without its post\'s link or title', async () => {
    for (const document of [{ post_title: 'A' }, { permalink: 'a', post_title: 'A' }, { permalink: '/', post_title: 'A' }, { permalink: `${SITE}/a/` }]) {
      const hits = JSON.stringify({ found: 1, page: 1, hits: [{ document }] });
      await assert.rejects(searchHdHub4u(SITE, 'love', 1, api(hits)), { code: 'unrecognized' }, JSON.stringify(document));
    }
  });
});
