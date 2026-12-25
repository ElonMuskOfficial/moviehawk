/**
 * VegaDrive's file page (one.vegadrive.me/s/<id>; posts link one.vegadrive.app, which redirects
 * there), behind Vegamovies' and RogMovies' "V-Drive [Multi]" buttons: the file's name and size,
 * its "Vegadrop (10Gbps Direct)" button, and its mirrors (Telegram, GoFile, Buzzheavier, ...), each
 * a link "/d/<id>/<mirror>" that leads there in a browser (live, 2026-11-03: 25 of 25 files; a zip
 * has no Vegadrop, only mirrors).
 *
 * Open Vegadrop with the file page as Referer and no cookies. Its response starts the API session:
 * its page ("/d/<id>/skydrop") calls "prepare" then "download-link" on every attempt. Only
 * "download-link" reports whether a Google file URL is available. Without the
 * session, both lead back to the file page. The answer says `expires_in_seconds: 120`, but that is
 * how long the page keeps its button ready: the file's URL still answered 20 minutes on (live,
 * 2026-11-03), so it is a download as any other.
 *
 * 2026-12-23: the file page also has "Watch Online" and "Direct Download" buttons over Vegadrop's,
 * and the file page uses HTTP/2 with navigation headers. The page's script asks
 * "/api/file/<id>" only for how far its mirrors are, not for links.
 */
import * as cheerio from 'cheerio';
import { setTimeout as sleep } from 'node:timers/promises';
import { EngineError } from '../errors.js';
import { textOf, urlOf } from '../html.js';
import { fetchHtml, fetchJson } from '../http.js';
import { webUrlOf } from '../urls.js';
import { createVegaDriveSession, navigationHeaders } from './vegadrive-http.js';

/** @typedef {import('./index.js').Download} Download */

// The size pill, "📦 1.29 GB": binary units (the file's 1,382,756,860 bytes, per VegaDrive's own
// API, are 1.29 GiB).
const UNITS = { KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };
const SIZE = /(\d+(?:\.\d+)?)\s*(KB|MB|GB|TB)\b/;
// The script's URLs, as JSON strings: `const prepareUrl = "https:\/\/one.vegadrive.me\/..."`.
const SCRIPT_URL = (name) => new RegExp(`\\b${name}\\s*=\\s*("(?:[^"\\\\]|\\\\.)*")`);
// The page backs off from 3 to 30 seconds between attempts and gives up after 90 seconds.
// A consumer that answers sooner waits less (`waitMs`).
const WAIT_MS = 90_000;
// The file is on Google: the page's script takes no other destination.
const FILE_HOST = /\.(?:googleusercontent|googlevideo)\.com$/;

/**
 * Reads a VegaDrive file page, and follows its Vegadrop button to the file.
 *
 * @param {string} url - On VegaDrive's current domain.
 * @param {import('../http.js').RequestOptions & { waitMs?: number }} [options] `waitMs`: how long
 *   Vegadrop's link is waited for, 90 s by default, as its page does. An optional headers.Cookie
 *   applies only to the file page.
 * @returns {Promise<{ filename: string, sizeBytes: number, downloads: Download[] }>} `downloads`:
 *   Vegadrop first, `direct`, or its button's own
 *   link, a page, when it cannot be followed; then the other buttons ("download", "watch") and each
 *   mirror, pages, by their names ("telegram").
 * @throws {EngineError} `unrecognized` for a page without the file's name or a size it can read,
 *   or without downloads; and fetchHtml's errors (`notFound`: a deleted file answers HTTP 404).
 */
export async function resolveVegaDrive(url, options = {}) {
  // Individual VegaDrive requests can exceed the engine's 8 s default during polling.
  options = { ...options, timeoutMs: options.timeoutMs ?? 15_000 };
  if (options.fetch) return resolveFile(url, options);
  const session = createVegaDriveSession(new URL(url).origin);
  try {
    return await resolveFile(url, { ...options, fetch: session.fetch });
  } finally {
    session.close();
  }
}

async function resolveFile(url, options) {
  const headers = { ...navigationHeaders };
  let fileCookie;
  for (const [key, value] of Object.entries(options.headers ?? {})) {
    if (key.toLowerCase() === 'cookie') fileCookie = value;
    else if (key.toLowerCase() !== 'referer') headers[key] = value;
  }
  options = { ...options, headers };
  const page = await fetchHtml(url, fileCookie ? { ...options, headers: { ...headers, Cookie: fileCookie } } : options);
  const $ = cheerio.load(page.html, { baseURI: page.url });
  const filename = textOf($('.file-name-head').first());
  const pill = $('.meta-pill').toArray().map((element) => SIZE.exec(textOf($(element)))).find(Boolean);
  if (!filename || !pill) throw new EngineError('unrecognized', 'No file name or size on the VegaDrive file page', { url });
  const [, amount, unit] = pill;

  // The big buttons: Vegadrop's leads to "/d/<id>/skydrop"; "Watch Online" and "Direct Download",
  // over it since 2026-12-23, to "/media/<name>/<id>".
  const buttons = $('a.btn-download-primary[href]').toArray().map((a) => $(a)).filter((button) => webUrlOf(urlOf(button)));
  const primary = buttons.find((button) => pathOf(button)[0] === 'd');
  const media = buttons.filter((button) => pathOf(button)[0] === 'media').map((button) => ({
    server: pathOf(button)[1] ?? 'other',
    kind: 'page',
    url: urlOf(button),
    // Its name, without the note under it: "Direct Download".
    label: textOf(button.find('.primary-link-content').clone().children('small').remove().end()) || textOf(button),
  }));
  const mirrors = $('.mirrors-grid a[href]').toArray().filter((a) => urlOf($(a))).map((a) => ({
    server: new URL(urlOf($(a))).pathname.split('/').filter(Boolean).at(-1) ?? 'other',
    kind: 'page',
    url: urlOf($(a)),
    // Its name, without the arrow beside it: "Telegram", not "Telegram →".
    label: textOf($(a).find('img + span').first()) || textOf($(a)),
  }));
  const downloads = [
    ...(primary ? [await vegadropOf(urlOf(primary), textOf(primary.find('.primary-link-content > span').first()) || textOf(primary), { ...options, referer: page.url })] : []),
    ...media,
    ...mirrors,
  ];
  if (downloads.length === 0) throw new EngineError('unrecognized', 'No downloads on the VegaDrive file page', { url });
  return { filename, sizeBytes: Math.round(Number(amount) * UNITS[unit]), downloads };
}

/**
 * Follows Vegadrop's button to the file using Vegadrop's own session.
 *
 * @param {string} url - The button's link: "/d/<id>/skydrop".
 * @param {string} label - Its text: "Vegadrop (10Gbps Direct)".
 * @returns {Promise<Download>} The file, `direct`; or the button's own link, a page, when the
 *   steps fail, are not ready within `waitMs`, or lead elsewhere than Google.
 */
async function vegadropOf(url, label, { referer, waitMs = WAIT_MS, ...options }) {
  const button = { server: 'vegadrop', kind: 'page', url, label };
  try {
    const origin = new URL(referer).origin;
    if (new URL(url).origin !== origin) return button;
    const headers = { ...options.headers, Referer: referer };
    const page = await fetchHtml(url, { ...options, headers });
    const jar = cookiesOf(page.headers);
    const prepareUrl = scriptUrlOf(page.html, 'prepareUrl');
    const linkUrl = scriptUrlOf(page.html, 'linkUrl');
    if (!prepareUrl || !linkUrl) return button;
    if ([prepareUrl, linkUrl].some(target => new URL(target).origin !== origin)) return button;

    // The page's script fetches JSON from the Vegadrop page, not the file listing.
    const apiHeaders = {
      ...headers, Referer: page.url, Accept: 'application/json',
      'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': 'same-origin', Priority: 'u=1, i',
      'Cache-Control': 'no-cache', Pragma: 'no-cache',
    };
    delete apiHeaders['Sec-Fetch-User'];
    delete apiHeaders['Upgrade-Insecure-Requests'];
    const json = {
      ...options,
      headers: apiHeaders,
      async fetch(target, init) {
        if (jar.size) init.headers.Cookie = cookieHeader(jar);
        const response = await options.fetch(target, init);
        for (const [name, value] of cookiesOf(response.headers)) jar.set(name, value);
        return response;
      },
    };
    const deadline = Date.now() + waitMs;
    for (let delay = 3000; ; delay = Math.min(30_000, delay * 2)) {
      // Even when prepare returns { ready: false }, download-link initiates the next step.
      await fetchJson(prepareUrl, json);
      const answer = await fetchJson(linkUrl, json);
      if (answer?.ready === true) {
        const fileUrl = webUrlOf(answer.download_url ?? '');
        if (!fileUrl || fileUrl.protocol !== 'https:' || fileUrl.username || fileUrl.password ||
            fileUrl.port || !FILE_HOST.test(fileUrl.hostname)) return button;
        return { ...button, kind: 'direct', url: fileUrl.href };
      }
      const wait = Math.max(delay, Number(answer?.retry_after_ms) || 0);
      if (Date.now() + wait >= deadline) return button;
      await sleep(wait, undefined, { signal: options.signal }).catch(() => {
        throw options.signal.reason;
      });
      if (Date.now() >= deadline) return button;
    }
  } catch (error) {
    // A step failed: the button stays as it is, a page that leads to the file in a browser.
    if (!(error instanceof EngineError)) throw error;
    return button;
  }
}

// The parts of a button's path: ["d", "<id>", "skydrop"].
const pathOf = (button) => new URL(urlOf(button)).pathname.split('/').filter(Boolean);

const cookieHeader = jar => [...jar].map(([name, value]) => `${name}=${value}`).join('; ');

function addCookie(jar, pair) {
  const at = pair.indexOf('=');
  if (at > 0) jar.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
}

/** @returns {Map<string, string>} The cookies an answer sets, by name. */
function cookiesOf(headers) {
  const cookies = new Map();
  for (const cookie of headers?.getSetCookie?.() ?? []) {
    const [pair] = cookie.split(';');
    addCookie(cookies, pair);
  }
  return cookies;
}

/** @returns {string | null} A URL the page's script holds, by its name; null when it holds none. */
function scriptUrlOf(html, name) {
  const literal = SCRIPT_URL(name).exec(html)?.[1];
  if (!literal) return null;
  try {
    return webUrlOf(JSON.parse(literal))?.href ?? null;
  } catch {
    return null;
  }
}
