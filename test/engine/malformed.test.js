import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import * as cheerio from 'cheerio';
import { answer } from './helpers.js';
import { createEngine } from '../../engine/index.js';

// A link that is no URL: cheerio's `prop` throws a TypeError for it.
const TYPO = 'https://hub cloud.ist/drive/abc';

// A saved page, with the last element `selector` finds given a link that is no URL.
function withTypo(name, selector, attribute = 'href') {
  const $ = cheerio.load(readFileSync(new URL(`../fixtures/${name}.html`, import.meta.url), 'utf8'));
  const element = $(selector).last();
  assert.equal(element.length, 1, `${name} has ${selector}`);
  element.attr(attribute, TYPO);
  return $.html();
}
const engineOn = (html) => createEngine(answer(html));
const urlsOf = ({ sections }) => sections.flatMap(({ lines }) => lines.flatMap(({ links }) => links.map(({ url }) => url)));

describe('a page with one link that is no URL', () => {
  it('gives a post\'s other links, and that one as the page writes it', async () => {
    for (const [name, selector, url] of [
      ['hdhub4u-movie', 'main.page-body :is(h2, h3, h4) a[href*="greenmotors"]', 'https://new10.hdhub4u.cl/a/'],
      ['4khdhub-movie', '.download-item a[href]', 'https://4khdhub.one/a-movie-1/'],
      ['vegamovies-movie', 'main.page-body p a[href*="nexdrive"]', 'https://vegamovies.lease/a/'],
    ]) {
      const urls = urlsOf(await engineOn(withTypo(name, selector)).scrapePost(url));
      assert.ok(urls.includes(TYPO), name);
      assert.ok(urls.some((link) => URL.canParse(link)), name);
    }
  });

  it('gives a gateway page\'s other links, and that one as the page writes it', async () => {
    for (const [name, selector, url] of [
      ['hublinks-episode-lines', '.entry-content a[href]', 'https://hblinks.lol/archives/1'],
      ['nexdrive-movie', '.entry-inner p a[href]', 'https://nexdrive.beer/genxfm1/'],
      ['hubdrive-pack', '.pack-clean-file a.pack-clean-link', 'https://hubdrive.bar/packs/1'],
    ]) {
      const urls = urlsOf(await engineOn(withTypo(name, selector)).expand(url));
      assert.ok(urls.includes(TYPO), name);
      assert.ok(urls.some((link) => URL.canParse(link)), name);
    }
  });

  // The saved listings are read as page 2, which 4KHDHub's is.
  it('leaves out a listing\'s card whose link it is, and a poster that is no URL is null', async () => {
    for (const [name, card, image, attribute, url] of [
      ['hdhub4u-listing', 'ul.recent-movies li figcaption a[href]', 'ul.recent-movies li img', 'src', 'https://new10.hdhub4u.cl'],
      ['4khdhub-listing', '.card-grid a[href]', '.card-grid a[href] img', 'src', 'https://4khdhub.one'],
      ['rogmovies-listing', '.movies-grid > a[href]', '.movies-grid > a[href] img', 'src', 'https://rogmovies.im'],
    ]) {
      const saved = await engineOn(readFileSync(new URL(`../fixtures/${name}.html`, import.meta.url), 'utf8')).scrapeListing(url, 2);
      assert.equal((await engineOn(withTypo(name, card)).scrapeListing(url, 2)).posts.length, saved.posts.length - 1, name);
      assert.equal((await engineOn(withTypo(name, image, attribute)).scrapeListing(url, 2)).posts.at(-1).posterUrl, null, name);
    }
  });
});
