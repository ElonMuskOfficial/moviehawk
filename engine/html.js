/**
 * What the engine reads off any page's HTML: an element's text, links, and lines of buttons.
 */

/**
 * @typedef {{ url: string, label: string | null }} Link
 *   `url`: absolute, resolved against the page's address. `label`: what the page says the link is,
 *   such as "720p x264 [850MB]" or "Download HubCloud"; null for a link without text (a logo).
 */

/**
 * @param {import('cheerio').Cheerio<any>} element
 * @returns {string} Its text as it reads on the page: runs of whitespace (line breaks, &nbsp;) are
 *   one space.
 */
export function textOf(element) {
  return element.text().replace(/\s+/g, ' ').trim();
}

/**
 * What a line of buttons starts with, which names what its buttons lead to: "720p – Drive |
 * Instant" starts with "720p" (without the dash after it).
 *
 * @param {import('cheerio').Cheerio<any> | null} line - A block holding a line of buttons.
 * @returns {string} Empty when the line starts with a button, or there is no line.
 */
export function lineStartOf(line) {
  if (!line) return '';
  return textBefore(line[0], line.find('a[href]')[0]).replace(/\s+/g, ' ').replace(/[\s–-]+$/, '').trim();
}

/** The text of `node` that comes before `stop`, one of its descendants. */
function textBefore(node, stop) {
  let text = '';
  const read = (current) => {
    if (current === stop) return true;
    if (current.type === 'text') text += current.data;
    return (current.children ?? []).some(read);
  };
  read(node);
  return text;
}

/**
 * An element's link or image, absolute. Cheerio throws a TypeError for one that is no URL
 * ("https://hub cloud.ist/..."): one typo on a page would fail all of it.
 *
 * @param {import('cheerio').Cheerio<any>} element - On a page loaded with its address as `baseURI`.
 * @param {'href' | 'src'} [name]
 * @returns {string | null} null for none, or for one that is no URL.
 */
export function urlOf(element, name = 'href') {
  try {
    return element.prop(name) ?? null;
  } catch {
    return null;
  }
}

/**
 * @param {import('cheerio').CheerioAPI} $ - The page, loaded with its address as `baseURI`.
 * @param {object} a - One of its `a[href]` elements.
 * @param {string} [label] - The button's name, when its text does not say it (a provider's own
 *   reading); its text by default.
 * @returns {Link} A link that is no URL (a typo) is given as the page writes it.
 */
export function linkOf($, a, label = textOf($(a))) {
  return { url: urlOf($(a)) ?? $(a).attr('href'), label: label || null };
}

/**
 * Whether a block is a line of buttons and nothing else: it has links, and its whole text is
 * theirs ("Download Now"; "⚡ G-Direct [Instant] ⚡ V-Cloud [Resumable]"; mirrors' URLs, one a
 * line). A link in a sentence is not one: "IMDb Rating:- 6.7/10", "Please Bookmark …
 * Vegamovies VgList.cv".
 *
 * @param {import('cheerio').CheerioAPI} $
 * @param {object} block
 * @returns {boolean}
 */
export function isButtonsBlock($, block) {
  const links = $(block).find('a[href]').toArray();
  if (links.length === 0) return false;
  const squash = (text) => text.replace(/\s+/g, '');
  return squash($(block).text()) === squash(links.map((a) => $(a).text()).join(''));
}
