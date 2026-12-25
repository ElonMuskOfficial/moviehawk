import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:http2';
import { brotliCompressSync } from 'node:zlib';
import { describe, it } from 'node:test';
import { answer } from '../helpers.js';
import { resolveVegaDrive } from '../../../engine/hosts/vegadrive.js';

// Live pages (2026-11-03), behind a NexDrive page's "V-Drive [Multi]": a VegaDrive file (Love in
// Disguise S01E04), a zip's (no Vegadrop), and a Vegadrop page.
const fixture = (name) => readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), 'utf8');
const serversOf = (downloads) => downloads.map(({ server, kind, label }) => [server, kind, label]);

function redirectedTo(url) {
  const response = new Response(null);
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

describe('resolveVegaDrive', () => {
  const URL_VD = 'https://one.vegadrive.me/s/2WdhhFFQ9qvp';
  const FILE_URL = 'https://lh3.googleusercontent.com/pw/AP1Gcz=dv';
  // The file page and Vegadrop issue separate sessions. Only the latter is used for JSON.
  function vegadrive({ filePage = fixture('vegadrive-file.html'), prepared = [{ ready: true }], link = { ready: true, download_url: FILE_URL, expires_in_seconds: 120 } } = {}) {
    const requests = [];
    const answers = [...prepared];
    const fetchFn = async (url, init) => {
      const { pathname } = new URL(url);
      const cookie = new Headers(init.headers).get('cookie');
      requests.push([pathname.split('/')[1] || pathname, cookie]);
      if (pathname.startsWith('/s/')) return new Response(filePage, { headers: { 'set-cookie': 'vegadrive-session=file; path=/; httponly' } });
      if (pathname.startsWith('/d/')) {
        if (cookie !== null || init.headers.Referer !== URL_VD) return redirectedTo(URL_VD);
        return new Response(fixture('vegadrive-vegadrop.html'), { headers: { 'set-cookie': 'vegadrive-session=abc; path=/; httponly' } });
      }
      if (cookie !== 'vegadrive-session=abc') return redirectedTo(URL_VD); // as the site, outside the session
      if (pathname.startsWith('/__vega_bridge/prepare/')) return Response.json(answers.shift() ?? { ready: true });
      if (pathname.startsWith('/download-link/')) return typeof link === 'number' ? new Response('', { status: link }) : Response.json(link);
      throw new Error(`No fake answer for ${url}`);
    };
    return { fetch: fetchFn, requests };
  }

  it('loads a compressed file page over HTTP/2 without forwarding an existing session', async (t) => {
    const server = createServer();
    t.after(() => server.close());
    const requests = [];
    server.on('stream', (stream, headers) => {
      requests.push(headers);
      if (headers[':path'] === '/start') {
        stream.respond({ ':status': 302, location: '/s/test?x=1' });
        stream.end();
      } else {
        stream.respond({ 'content-encoding': 'br' });
        stream.end(brotliCompressSync(fixture('vegadrive-zip.html')));
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const file = await resolveVegaDrive(`http://127.0.0.1:${server.address().port}/start`, {
      headers: { Referer: URL_VD },
    });
    assert.equal(file.filename, 'Dead-End.Job.S01.480p.NF.WEB-DL.HIN-KOR.x264.ESub-1VegaMovies.tw.zip');
    assert.deepEqual(requests.map(h => h[':path']), ['/start', '/s/test?x=1']);
    for (const headers of requests) {
      assert.equal(headers.cookie, undefined);
      assert.equal(headers.referer, undefined);
      assert.equal(headers['sec-fetch-mode'], 'navigate');
      assert.equal(headers['sec-fetch-dest'], 'document');
      assert.match(headers['user-agent'], /Chrome\/159/);
    }
  });

  it('limits caller cookies to the file page and uses only the new Vegadrop session for JSON', async () => {
    const options = vegadrive();
    await resolveVegaDrive(URL_VD, { ...options, headers: { cookie: 'vegadrive-session=old==; other=1' } });
    assert.deepEqual(options.requests, [
      ['s', 'vegadrive-session=old==; other=1'], ['d', null],
      ['__vega_bridge', 'vegadrive-session=abc'], ['download-link', 'vegadrive-session=abc'],
    ]);
  });

  it('cancels a stalled HTTP/2 response with the original reason and closes the session', async (t) => {
    const server = createServer();
    t.after(() => server.close());
    const controller = new AbortController();
    const reason = new Error('client disconnected');
    server.on('stream', stream => {
      stream.respond({ ':status': 200 });
      stream.write('partial response');
      controller.abort(reason);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await assert.rejects(resolveVegaDrive(`http://127.0.0.1:${server.address().port}/s/file`, {
      signal: controller.signal,
    }), error => error === reason);
  });

  it('does not send cookies to a different origin after an HTTP/2 redirect', async (t) => {
    const server = createServer();
    t.after(() => server.close());
    const paths = [];
    server.on('stream', (stream, headers) => {
      paths.push(headers[':path']);
      stream.respond({ ':status': 302, location: 'https://example.invalid/redirected' });
      stream.end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await assert.rejects(resolveVegaDrive(`http://127.0.0.1:${server.address().port}/s/file`, {
      headers: { Cookie: 'session=test' },
    }), { code: 'transient', message: /Unexpected VegaDrive redirect origin/ });
    assert.deepEqual(paths, ['/s/file']);
  });

  it('uses the file page for the navigation and the Vegadrop page for JSON requests', async () => {
    const site = vegadrive();
    const calls = [];
    const fetch = async (url, init) => {
      calls.push({ url, headers: new Headers(init.headers) });
      return site.fetch(url, init);
    };
    await resolveVegaDrive(URL_VD, { fetch });
    const [file, page, prepare, link] = calls;
    assert.equal(file.headers.get('sec-fetch-site'), 'none');
    assert.equal(page.headers.get('referer'), file.url);
    assert.equal(page.headers.has('cookie'), false);
    assert.equal(page.headers.get('sec-fetch-site'), 'none');
    assert.equal(page.headers.get('sec-fetch-mode'), 'navigate');
    for (const { headers } of [prepare, link]) {
      assert.equal(headers.get('referer'), page.url);
      assert.equal(headers.get('accept'), 'application/json');
      assert.equal(headers.get('sec-fetch-mode'), 'cors');
      assert.equal(headers.get('sec-fetch-dest'), 'empty');
      assert.equal(headers.get('sec-fetch-site'), 'same-origin');
      assert.equal(headers.has('sec-fetch-user'), false);
      assert.equal(headers.has('upgrade-insecure-requests'), false);
    }
  });

  it('keeps the browser link and mirrors when Vegadrop returns a challenge', async () => {
    const site = vegadrive();
    const fetch = (url, init) => new URL(url).pathname.startsWith('/d/')
      ? new Response('', { status: 403, headers: { 'cf-mitigated': 'challenge' } })
      : site.fetch(url, init);
    const { downloads } = await resolveVegaDrive(URL_VD, { fetch });
    assert.equal(downloads[0].kind, 'page');
    assert.equal(downloads[0].url, 'https://one.vegadrive.me/d/2WdhhFFQ9qvp/skydrop');
    assert.equal(downloads[1].server, 'telegram');
  });

  it('reads the file\'s name and size, follows Vegadrop to the file in the page\'s session, and gives the mirrors', async () => {
    const options = vegadrive();

    const file = await resolveVegaDrive(URL_VD, options);

    assert.equal(file.filename, 'Love.in.Disguise.S01E04.720p.WEB-DL.HIN-KOR.x265.ESub-1VeGamovies.tw.mkv');
    assert.equal(file.sizeBytes, Math.round(266.11 * 1024 ** 2));
    assert.deepEqual(serversOf(file.downloads), [
      ['vegadrop', 'direct', 'Vegadrop (10Gbps Direct)'],
      ['telegram', 'page', 'Telegram'],
      ['transferit', 'page', 'Transferit'],
      ['gofile', 'page', 'Gofile'],
      ['buzzheavier', 'page', 'Buzzheavier'],
      ['vikingfile', 'page', 'VikingFile'],
    ]);
    const [vegadrop, telegram] = file.downloads;
    assert.equal(vegadrop.url, FILE_URL);
    assert.equal(telegram.url, 'https://one.vegadrive.me/d/2WdhhFFQ9qvp/telegram');
    assert.deepEqual(options.requests, [
      ['s', null], ['d', null], ['__vega_bridge', 'vegadrive-session=abc'], ['download-link', 'vegadrive-session=abc'],
    ]);
  });

  it('follows Vegadrop past the buttons over it, and gives those as pages', async () => {
    // The page of 2026-12-23: "Watch Online" and "Direct Download" come first.
    const button = (path, content) => `<a class="btn-download-primary" href="https://one.vegadrive.me/${path}"><span class="provider-icon">⚡</span> <span class="primary-link-content">${content}</span></a>`;
    const filePage = `<h2 class="file-name-head">A.mkv</h2><span class="meta-pill">📦 2.54 GB</span>
      ${button('media/watch/2WdhhFFQ9qvp', 'Watch Online')}
      ${button('media/download/2WdhhFFQ9qvp', 'Direct Download <small class="provider-notice">Resumable · Original file</small>')}
      ${button('d/2WdhhFFQ9qvp/skydrop', '<span>Vegadrop (10Gbps Direct)</span> <small>Use on Wi-Fi</small>')}`;

    const { downloads } = await resolveVegaDrive(URL_VD, vegadrive({ filePage }));

    assert.deepEqual(serversOf(downloads), [
      ['vegadrop', 'direct', 'Vegadrop (10Gbps Direct)'],
      ['watch', 'page', 'Watch Online'],
      ['download', 'page', 'Direct Download'],
    ]);
    assert.equal(downloads[0].url, FILE_URL);
    assert.equal(downloads[2].url, 'https://one.vegadrive.me/media/download/2WdhhFFQ9qvp');
  });

  it('checks download-link even when prepare is false and refreshes cookies after HTTP 202', async () => {
    const site = vegadrive();
    const calls = [];
    const fetch = async (url, init) => {
      const step = new URL(url).pathname.split('/')[1];
      if (!['__vega_bridge', 'download-link'].includes(step)) return site.fetch(url, init);
      calls.push([step, init.headers.Cookie]);
      if (step === '__vega_bridge') return Response.json({ ready: false });
      if (calls.length === 2) return Response.json({ ready: false, retry_after_ms: 2500 }, {
        status: 202, headers: { 'set-cookie': 'vegadrive-session=updated; path=/; httponly' },
      });
      return Response.json({ ready: true, download_url: FILE_URL });
    };
    const [vegadrop] = (await resolveVegaDrive(URL_VD, { fetch, waitMs: 5000 })).downloads;
    assert.equal(vegadrop.kind, 'direct');
    assert.equal(vegadrop.url, FILE_URL);
    assert.deepEqual(calls, [
      ['__vega_bridge', 'vegadrive-session=abc'], ['download-link', 'vegadrive-session=abc'],
      ['__vega_bridge', 'vegadrive-session=updated'], ['download-link', 'vegadrive-session=updated'],
    ]);
  });

  it('gives Vegadrop\'s button as a page when its steps fail, or lead anywhere but Google', async () => {
    for (const link of [500, { ready: true, download_url: 'https://example.com/a.mkv' }, { ready: true, download_url: 'http://lh3.googleusercontent.com/a' }, { ready: true, download_url: 'https://lh3.googleusercontent.com:444/a' }]) {
      const [vegadrop] = (await resolveVegaDrive(URL_VD, vegadrive({ link }))).downloads;
      assert.deepEqual([vegadrop.kind, vegadrop.url], ['page', 'https://one.vegadrive.me/d/2WdhhFFQ9qvp/skydrop'], JSON.stringify(link));
    }
  });

  it('waits for Vegadrop no longer than its consumer says (waitMs), then gives its button', async () => {
    const options = { ...vegadrive({ prepared: [{ ready: false }], link: { ready: false, retry_after_ms: 2500 } }), waitMs: 1000 };

    const [vegadrop] = (await resolveVegaDrive(URL_VD, options)).downloads;

    assert.deepEqual([vegadrop.kind, vegadrop.url], ['page', 'https://one.vegadrive.me/d/2WdhhFFQ9qvp/skydrop']);
    assert.deepEqual(options.requests.map(([step]) => step), ['s', 'd', '__vega_bridge', 'download-link']);
  });

  it('gives a zip\'s mirrors alone: it has no Vegadrop', async () => {
    const file = await resolveVegaDrive('https://one.vegadrive.me/s/J9rF9lOtx80V', vegadrive({ filePage: fixture('vegadrive-zip.html') }));

    assert.equal(file.filename, 'Dead-End.Job.S01.480p.NF.WEB-DL.HIN-KOR.x264.ESub-1VegaMovies.tw.zip');
    assert.deepEqual(serversOf(file.downloads), [['transferit', 'page', 'Transferit']]);
  });

  it('is unrecognized for a page without the file\'s name or size, and notFound for a file that is gone', async () => {
    await assert.rejects(resolveVegaDrive(URL_VD, answer('<title>Just a moment...</title>')), { code: 'unrecognized', url: URL_VD });
    await assert.rejects(resolveVegaDrive(URL_VD, answer('', { status: 404 })), { code: 'notFound' });
  });
});
