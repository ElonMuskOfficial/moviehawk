/**
 * HDHub4u (new10.hdhub4u.cl): its post pages (/<slug>/), listing pages (/, /page/<n>/), and the
 * search API its search page asks.
 */
import * as cheerio from 'cheerio';
import { EngineError } from '../errors.js';
import { lineStartOf, linkOf, textOf } from '../html.js';
import { fetchHtml, fetchJson } from '../http.js';
import { jsonLdOf } from '../json-ld.js';
import { newLine, newSection } from '../sections.js';
import { hasLabel, webUrlOf } from '../urls.js';

/** @typedef {import('./index.js').Post} Post
 * @typedef {import('./index.js').PostCard} PostCard
 * @typedef {import('./index.js').Section} Section */

// A movie's title states its year, "Wrong Turn (2003) BluRay ..."; a series' does not,
// "MobLand (Season 2) ..." (live, 2026-10-31: 15 of 15 movies, 6 of 6 series).
const YEAR = /\((\d{4})\)/;
const IMDB_TITLE = /^\/title\/(tt\d+)\//;
// A player's button: "WATCH", "WATCH-1", "PLAYER-2".
const PLAYER = /^(WATCH|PLAYER)\b[-\s]*\d*$/i;
const HEADING = 'h1, h2, h3, h4, h5, h6';
// What a post's buttons are in: a heading, or for the 2017–18 posts' servers, a paragraph.
const LINE = `${HEADING}, p`;

/**
 * Whether a link of the post's body is a download button. A button is a link in a heading:
 * "480p x264 [1GB]", "720p – Drive | Instant | WATCH" (live, 2026-11-02: 729 posts of 2017 to 2026,
 * 5,076 links with text in headings off the site, all downloads or players but for one IMDb link);
 * or a link that is its paragraph's whole text, as the 2017–18 posts' servers are: "Openload.co",
 * "LINKSTAKER HIGH SPEED", "Torrent Link" (live, 2026-11-02: 296 posts, 79 with such links, all
 * servers). The other links are in a sentence or a line of the info box, or are an image: the
 * site's promo ("VISIT & SHARE HDHub4u"), its genres ("Genre: Action | Crime"), IMDb's rating and
 * the cast, the screenshots; or have no text (WhatsApp). A link to the site itself, on any of its
 * domains ("[How To Download]", another post), is not a download either. Which gateways and hosts
 * the engine knows does not matter here: a button to another one is a download all the same.
 *
 * @returns {boolean}
 */
function isButton($, a) {
  const text = textOf($(a));
  if (!text) return false;
  if ($(a).closest(HEADING).length === 0 && textOf($(a).closest('p')) !== text) return false;
  // Any URL, a torrent's magnet too: which to follow is the consumer's (identify).
  const url = webUrlOf($(a).prop('href'));
  return !(url && hasLabel(url, 'hdhub4u'));
}

/**
 * The post's download buttons, as the page groups them: a heading, a horizontal flex row of
 * headings ("EPiSODE 1 | WATCH-1 | PLYR-2", each in its own heading inside one flex `<div>`), or
 * a paragraph with buttons is a line; a heading without links is the title of the lines under it,
 * up to the next one: ": DOWNLOAD LINKS :" over "480p x264 [1GB]", "EPiSODE 1" over
 * "720p – Drive | Instant | WATCH", "Download Links" over "Torrent Link" (live, 2026-11-02: 729
 * posts, 5,076 buttons in 3,500 lines, each line under such a heading). What a heading says plays
 * no part: an episode, a note ("[HINDI – TAMIL – TELUGU]") and a film of a collection are titles
 * alike. A heading with links but no button ("[How To Download]", the screenshots) is neither, nor
 * is an empty one. A paragraph titles nothing (it is the post's prose: its plot, its notes), but
 * for one that the page sets apart as a heading: all bold, without links, alone between two rules,
 * `<hr><p><strong>| BONUS EPiSODES |</strong></p><hr>` (live, 2026-11-03: 261 posts of 2017 to
 * 2026, 5 such paragraphs over lines: "| BONUS EPiSODES |", "New Episodes Every Week",
 * "[DS4K – Encoded from 4K]"; a storyline alone between rules is not bold).
 *
 * @returns {Section[]} In page order; a line's title is its text before its first button ("720p"),
 *   or, for a button alone in its line, its text ("720p x264 [850MB]"), or null for a line of
 *   buttons only ("EPiSODE 1 | WATCH"); a link's label is its button's name (buttonOf).
 */
function sectionsOf($, body) {
  const sections = [];
  let section = newSection();
  sections.push(section);
  const isLine = (element) => $(element).is(LINE) || isFlexLine($, element);
  // The page's blocks, rules too, without the empty ones: a rule's neighbours are what is next to it.
  const blocks = body.find(`${LINE}, div[style], hr`).toArray()
    .filter((element) => $(element).is('hr') || isLine(element))
    .filter((element) => !$(element).parents().toArray().some(isLine)) // part of the line around it
    .filter((element) => $(element).is('hr') || textOf($(element)) || $(element).find('img, a[href]').length > 0);
  for (const [index, element] of blocks.entries()) {
    if ($(element).is('hr')) continue;
    const links = $(element).find('a[href]').toArray();
    if (links.length === 0) {
      if ($(element).is('p') && !isSetApart($, element, blocks[index - 1], blocks[index + 1])) continue;
      if (!textOf($(element))) continue;
      section = newSection({ title: textOf($(element)) });
      sections.push(section);
      continue;
    }
    const buttons = links.filter((a) => isButton($, a));
    if (buttons.length === 0) continue;
    // A button alone in its line names its file itself; otherwise the text before the buttons does.
    const alone = buttons.length === 1 && textOf($(element)) === textOf($(buttons[0]));
    const title = alone ? textOf($(element)) : lineStartOf($(element));
    section.lines.push(newLine(title, buttons.map((a) => linkOf($, a, buttonOf($, a, links)))));
  }
  return sections.filter(({ lines }) => lines.length > 0);
}

/**
 * Whether a div is a horizontal flex row of headings with links ("EPiSODE 1 | WATCH-1 | PLYR-2",
 * each in its own `<h3>`/`<h4>` inside one flex `<div>`, live 2026-12-09: Dark S01), which sits on
 * one visual line without being a column or outer layout container.
 *
 * @returns {boolean}
 */
function isFlexLine($, element) {
  if (!$(element).is('div')) return false;
  const style = $(element).attr('style') ?? '';
  return /(?:^|;)\s*display\s*:\s*(?:inline-)?flex\b/i.test(style)
    && !/(?:^|;)\s*flex-direction\s*:\s*column/i.test(style)
    && $(element).find(HEADING).length > 0
    && $(element).find('a[href]').length > 0
    && $(element).find('div, p, hr').length === 0;
}

/**
 * Whether a paragraph without links is set apart as a heading: all its text in one bold element,
 * and a rule on each side of it.
 *
 * @returns {boolean}
 */
function isSetApart($, paragraph, before, after) {
  const text = textOf($(paragraph));
  const bold = $(paragraph).find('strong, b').toArray().some((element) => textOf($(element)) === text);
  return Boolean(text) && bold && $(before).is('hr') && $(after).is('hr');
}

// The post's IMDb id, from the one link in the box of its ratings: IMDb's title page
// ("www.imdb.com/title/tt0295700/reference/?ref_=fn_t_1"), or TMDB's for a title IMDb does not
// have (live, 2026-10-31: 18 and 3 of 21 posts).
function imdbIdOf(href) {
  const url = webUrlOf(href);
  return url?.hostname === 'www.imdb.com' ? IMDB_TITLE.exec(url.pathname)?.[1] ?? null : null;
}

// The post's publication time, ISO 8601 in UTC; null when the page states none, or one that is no
// date.
function isoDateOf(text) {
  if (typeof text !== 'string') return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Reads one HDHub4u post page.
 *
 * @param {string} url - On HDHub4u's current domain.
 * @param {import('../http.js').RequestOptions} [options]
 * @returns {Promise<{ post: Post, sections: Section[] }>} `sections`: the post's download buttons
 *   (isButton), whatever gateway or host they lead to, as the page groups them (sectionsOf).
 * @throws {EngineError} `unrecognized` for a page without the post's title (a challenge page, a
 *   changed layout), and fetchHtml's errors (`notFound`: HDHub4u answers a missing post with
 *   HTTP 404).
 */
export async function scrapeHdHub4uPost(url, options) {
  const page = await fetchHtml(url, options);
  const $ = cheerio.load(page.html, { baseURI: page.url });
  const title = textOf($('h1.page-title .material-text').first());
  if (!title) throw new EngineError('unrecognized', 'No title on the HDHub4u post page', { url });
  const body = $('main.page-body').first();
  const datePublished = jsonLdOf($, ['BlogPosting'])?.datePublished;

  return {
    post: {
      provider: 'hdhub4u',
      url: page.url,
      title,
      year: Number(YEAR.exec(title)?.[1]) || null,
      imdbId: imdbIdOf($('[data-attrid="kc:/film/film:reviews"] a[href]').first().prop('href')),
      // The poster is the body's first image.
      posterUrl: body.find('img[src]').first().prop('src') ?? null,
      publishedAt: isoDateOf(datePublished),
    },
    sections: sectionsOf($, body),
  };
}

/**
 * A button's name. A player whose text is only its number is the line's next player, named as the
 * one before it: "EPiSODE 1 | WATCH-1 | 2" is WATCH-1 and WATCH-2 (live, 2026-11-01: The Great
 * Indian Kapil Show S05, each episode).
 *
 * @returns {string} The button's text, or the player's name for a number after a player.
 */
function buttonOf($, a, links) {
  const text = textOf($(a));
  if (!/^\d+$/.test(text)) return text;
  const before = links[links.indexOf(a) - 1];
  const player = before && PLAYER.exec(textOf($(before)))?.[1];
  return player ? `${player}-${text}` : text;
}

/**
 * Reads one HDHub4u listing page: its grid of posts. The page's other links are categories and
 * the site's own pages. Page 1 lists about as many posts as pages 2 to 6, which list 15 each, so
 * pages share posts (live, 2026-10-31: 85 posts on page 1, 14 of page 2's on it).
 *
 * @param {string} url - Such as "https://new10.hdhub4u.cl/page/2/".
 * @param {import('../http.js').RequestOptions} [options]
 * @returns {Promise<{ posts: PostCard[], hasNextPage: boolean }>} `posts`: in page order. A card's
 *   title is its caption, the post's title; its image is the poster, smaller than on the post page
 *   (w342, not w400). `hasNextPage`: whether the pagination links a next page (live, 2026-10-31:
 *   every page but the last, 971).
 * @throws {EngineError} `unrecognized` for a page without posts, and fetchHtml's errors
 *   (`notFound`: HDHub4u answers a page after the last with HTTP 404).
 */
export async function scrapeHdHub4uListing(url, options) {
  const page = await fetchHtml(url, options);
  const $ = cheerio.load(page.html, { baseURI: page.url });
  // A card without its post's link is no post's card.
  const posts = $('ul.recent-movies li').toArray().map((card) => ({
    url: $(card).find('figcaption a[href]').first().prop('href'),
    title: textOf($(card).find('figcaption').first()),
    posterUrl: $(card).find('img[src]').first().prop('src') ?? null,
  })).filter(({ url }) => url);
  if (posts.length === 0) throw new EngineError('unrecognized', 'No posts on the HDHub4u listing page', { url });
  return { posts, hasNextPage: $('.pagination a.next[href]').length > 0 };
}

// HDHub4u's search page (/search.html) asks this API from the browser, 15 posts a page (live,
// 2026-10-31). The engine asks it as the page does, without the page's analytics tag, so the
// site's "popular searches" do not count the engine's.
const SEARCH_API = 'https://search.pingora.fyi/collections/post/documents/search';
const SEARCH_PAGE_SIZE = 15;

/** A permalink (full URL or "/path") as a post URL on the site's domain; null when it is not one. */
function postUrlOf(siteUrl, permalink) {
  if (typeof permalink !== 'string') return null;
  const { origin } = new URL(siteUrl);
  const parsed = webUrlOf(permalink.startsWith('/') ? `${origin}${permalink}` : permalink);
  return parsed && parsed.pathname !== '/' ? `${origin}${parsed.pathname}` : null;
}

/**
 * Searches HDHub4u's posts as its search page does. The API answers 403 without the site as
 * Referer.
 *
 * @param {string} siteUrl - On HDHub4u's current domain.
 * @param {string} query
 * @param {number} page - From 1.
 * @param {import('../http.js').RequestOptions} [options]
 * @returns {Promise<{ posts: PostCard[], hasNextPage: boolean }>} `posts`: newest first, as the
 *   page sorts them; none when nothing matches. A post's URL is its permalink's path on the site's
 *   domain. `hasNextPage`: whether the API has more posts than the pages up to this one hold.
 * @throws {EngineError} `notFound` for a page after the last; `unrecognized` for an answer without
 *   its hits; and fetchJson's errors.
 */
export async function searchHdHub4u(siteUrl, query, page, options) {
  const api = new URL(SEARCH_API);
  const params = {
    q: query,
    query_by: 'post_title,category,stars,director,imdb_id',
    query_by_weights: '4,2,2,2,4',
    sort_by: 'sort_by_date:desc',
    limit: SEARCH_PAGE_SIZE,
    highlight_fields: 'none',
    use_cache: 'true',
    page,
  };
  for (const [name, value] of Object.entries(params)) api.searchParams.set(name, String(value));
  const answer = await fetchJson(api.href, { ...options, headers: { ...options?.headers, Referer: `${new URL(siteUrl).origin}/` } });
  if (!Array.isArray(answer?.hits) || typeof answer.found !== 'number') {
    throw new EngineError('unrecognized', 'No hits in the HDHub4u search answer', { url: api.href });
  }
  const posts = answer.hits.map((hit) => {
    const url = postUrlOf(siteUrl, hit?.document?.permalink);
    if (typeof hit?.document?.post_title !== 'string' || !url) return null;
    return {
      url,
      title: hit.document.post_title,
      posterUrl: hit.document.post_thumbnail ?? null,
    };
  });
  // Every hit states its post's link and title: a card has both.
  if (posts.some((post) => !post)) {
    throw new EngineError('unrecognized', 'A hit without its post in the HDHub4u search answer', { url: api.href });
  }
  if (posts.length === 0 && page > 1) {
    const last = Math.ceil(answer.found / SEARCH_PAGE_SIZE) || 1;
    throw new EngineError('notFound', `HDHub4u says page ${page} does not exist (its last is ${last})`, { url: api.href });
  }
  return {
    posts,
    hasNextPage: page * SEARCH_PAGE_SIZE < answer.found,
  };
}
