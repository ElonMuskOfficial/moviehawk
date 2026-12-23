import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { EngineError } from '../../engine/index.js';
import { appWith, fakeEngine } from './helpers.js';

const POST_URL = 'https://4khdhub.one/dexter-series-5785/';
const POST = 'sites/4khdhub/posts/dexter-series-5785';
const FILE_URL = 'https://hubcloud.ist/drive/xukqlp6jbsf8wja';

/** An MCP client connected to the app on `answer`'s engine, over HTTP as a real one. */
async function connect(t, answer) {
  const { engine, calls } = fakeEngine(answer);
  const app = await appWith(engine);
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${address}/mcp`)));
  t.after(async () => {
    await client.close();
    await app.close();
  });
  const call = async (name, args) => {
    const { content, isError = false } = await client.callTool({ name, arguments: args });
    return { text: content.map(({ text }) => text).join('\n'), isError };
  };
  return { app, address, client, call, calls };
}

const card = (title, url = POST_URL) => ({ url, title, posterUrl: 'https://image.tmdb.org/t/p/w500/a.jpg' });
const line = (n, url = `https://greenmotors.club/?id=${n}`) => ({ title: `Episode-${n}`, file: null, tags: ['2.46 GB'], links: [{ url, label: 'Download HubCloud' }] });
const season = (title, lines) => ({ title, tab: null, tags: [], episodes: true, lines });
const post = (sections) => ({
  post: { url: POST_URL, title: 'Dexter', year: 2006, imdbId: null, posterUrl: null, publishedAt: null },
  sections,
});
const range = (length) => Array.from({ length }, (_, i) => i + 1);

describe('the MCP server', () => {
  it('gives four read-only tools, and instructions whose first 512 characters say the whole flow', async (t) => {
    const { client } = await connect(t, () => {});

    const { tools } = await client.listTools();

    assert.deepEqual(tools.map(({ name }) => name), ['search_titles', 'list_latest', 'get_post', 'open_link']);
    for (const { name, annotations } of tools) assert.equal(annotations.readOnlyHint, true, name);
    const start = client.getInstructions().slice(0, 512);
    for (const { name } of tools.filter(({ name }) => name !== 'list_latest')) assert.ok(start.includes(name), name);
    assert.ok(start.includes('expire'));
  });

  it('gives its responses a Request-Id, as every route', async (t) => {
    const { address } = await connect(t, () => {});

    const response = await fetch(`${address}/mcp`);
    await response.text();

    assert.equal(response.status, 405);
    assert.match(response.headers.get('request-id'), /^[0-9a-f-]{36}$/);
  });
});

describe('a tool', () => {
  it('fails without the error\'s message when a route cannot be asked', async (t) => {
    const { app, call } = await connect(t, () => {});
    app.inject = async () => {
      throw new Error('secret internals');
    };

    assert.deepEqual(await call('list_latest', { site: '4khdhub' }), { text: 'The API failed to answer. Try again later.', isError: true });
  });
});

describe('search_titles', () => {
  it('searches every site at once, and answers with those that do when one fails', async (t) => {
    const { call, calls } = await connect(t, (siteUrl) => {
      if (siteUrl === 'https://4khdhub.one') return { posts: [card('Dexter\n- injected')], hasNextPage: true };
      if (siteUrl === 'https://new10.hdhub4u.cl') throw new EngineError('transient', 'new10.hdhub4u.cl did not answer', { url: siteUrl });
      return { posts: [], hasNextPage: false };
    });

    const { text, isError } = await call('search_titles', { query: 'dexter' });

    assert.equal(calls.length, 4);
    assert.equal(isError, false);
    assert.match(text, /hdhub4u: failed\. new10\.hdhub4u\.cl did not answer\. .*another/);
    assert.match(text, /4khdhub:\n- Dexter - injected\n  post: sites\/4khdhub\/posts\/dexter-series-5785\n  poster: https:\/\/image\.tmdb\.org\/t\/p\/w500\/a\.jpg\n  More: site 4khdhub, page 2/);
    assert.match(text, /vegamovies: no matches/);
  });

  it('is an error when no site answers', async (t) => {
    const { call } = await connect(t, (url) => {
      throw new EngineError('transient', 'No answer', { url });
    });

    assert.equal((await call('search_titles', { query: 'dexter' })).isError, true);
  });

  it('reads a further page of one site only', async (t) => {
    const { call, calls } = await connect(t, () => ({ posts: [card('Dexter')], hasNextPage: false }));

    assert.equal((await call('search_titles', { query: 'dexter', page: 2 })).isError, true);
    assert.deepEqual(calls, []);
    await call('search_titles', { query: 'dexter', page: 2, site: '4khdhub' });
    assert.deepEqual(calls, [['searchPosts', 'https://4khdhub.one', 'dexter', 2]]);
  });
});

describe('list_latest', () => {
  it('gives a site\'s posts, without their posters, and its next page', async (t) => {
    const { call } = await connect(t, () => ({ posts: [card('Dexter')], hasNextPage: true }));

    const { text } = await call('list_latest', { site: '4khdhub' });

    assert.equal(text, `- Dexter\n  post: ${POST}\nMore: page 2`);
  });
});

describe('get_post', () => {
  it('gives a short post whole', async (t) => {
    const { call } = await connect(t, () => post([season('S01 1080p', [line(1)])]));

    const { text } = await call('get_post', { post: POST });

    assert.equal(text, `Dexter (2006)\nPage: ${POST_URL}\n\nSection 1: S01 1080p\n- Episode-1 | 2.46 GB\n    Download HubCloud (greenmotors): https://greenmotors.club/?id=1`);
  });

  it('gives a long post\'s outline, then the section asked for', async (t) => {
    const { call } = await connect(t, () => post(range(25).map((n) => season(`S${n}`, range(24).map((i) => line(n * 100 + i))))));

    const outline = await call('get_post', { post: POST });
    const section = await call('get_post', { post: POST, section: 25 });
    const none = await call('get_post', { post: POST, section: 26 });

    assert.match(outline.text, /Section 25: S25, 24 lines/);
    assert.doesNotMatch(outline.text, /greenmotors/);
    assert.match(section.text, /id=2501\n/);
    assert.doesNotMatch(section.text, /id=2401\n/);
    assert.equal(none.isError, true);
  });

  it('gives a section too long for one answer in parts, every line once', async (t) => {
    const { call } = await connect(t, () => post([season('All', range(400).map((n) => line(n)))]));

    const seen = [];
    let from = 1;
    while (from) {
      const { text } = await call('get_post', { post: POST, section: 1, from_line: from });
      assert.ok(text.length < 21_000);
      seen.push(...[...text.matchAll(/id=(\d+)/g)].map(([, n]) => Number(n)));
      from = Number(text.match(/from_line (\d+)/)?.[1] ?? 0);
    }

    assert.deepEqual(seen, range(400));
  });

  it('reads a post whose name is not plain ASCII', async (t) => {
    const { call, calls } = await connect(t, () => post([]));

    const { text } = await call('get_post', { post: 'sites/hdhub4u/posts/wall·e-2008' });

    assert.deepEqual(calls, [['scrapePost', 'https://new10.hdhub4u.cl/wall%C2%B7e-2008/']]);
    assert.match(text, /no download links/);
  });

  it('refuses a name that is not a post\'s, and says what to do when the post is gone', async (t) => {
    const { call, calls } = await connect(t, (url) => {
      throw new EngineError('notFound', 'The post does not exist', { url });
    });

    for (const name of ['dexter', 'sites/4khdhub/posts/..', 'sites/4khdhub/posts/a/b']) assert.equal((await call('get_post', { post: name })).isError, true, name);
    assert.deepEqual(calls, []);
    const gone = await call('get_post', { post: POST });
    assert.equal(gone.isError, true);
    assert.match(gone.text, /The post does not exist\. .*search again/);
  });
});

describe('open_link', () => {
  it('gives a file\'s name, size and downloads', async (t) => {
    const { call, calls } = await connect(t, () => ({
      filename: 'Dexter.S01E01.mkv', sizeBytes: 2_641_404_887, downloads: [{ server: 'fsl', kind: 'direct', url: 'https://example.r2.dev/a.mkv', label: 'FSL' }],
    }));

    const { text } = await call('open_link', { url: FILE_URL });

    assert.deepEqual(calls, [['resolve', FILE_URL]]);
    assert.match(text, /^File: Dexter\.S01E01\.mkv, 2\.46 GB, on hubcloud\n/);
    assert.match(text, /- fsl \(direct\): https:\/\/example\.r2\.dev\/a\.mkv$/);
  });

  it('gives the links of a page of files, to open one', async (t) => {
    const { call } = await connect(t, () => ({
      title: 'Lupin.S04E01', tags: ['Includes 9 files'], links: [],
      sections: [{ title: null, lines: [{ title: '480p', tags: [], links: [{ url: 'https://hubdrive.bar/file/1', label: 'Drive' }] }] }],
    }));

    const { text } = await call('open_link', { url: 'https://hblinks.lol/archives/121795' });

    assert.equal(text, 'Lupin.S04E01 | Includes 9 files\nChoose a link and open it with open_link:\nSection 1: (no title)\n- 480p\n    Drive (hubdrive): https://hubdrive.bar/file/1');
  });

  it('sends a post to get_post, and a site it cannot read to the browser, without reading either', async (t) => {
    const { call, calls } = await connect(t, () => {});

    assert.match((await call('open_link', { url: POST_URL })).text, new RegExp(`get_post: ${POST}`));
    assert.match((await call('open_link', { url: 'https://example.com/a' })).text, /browser: https:\/\/example\.com\/a/);
    assert.equal((await call('open_link', { url: 'magnet:?xt=urn:btih:91e6' })).isError, true);
    assert.deepEqual(calls, []);
  });
});
