import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EngineError } from '../../engine/index.js';
import { appWith as app, fakeEngine, fakeRedis } from './helpers.js';
import { redisFromEnv } from '../../src/cache.js';

const id = (url) => Buffer.from(url).toString('base64url');
// A link to a file, and one to a page of files: each kind is kept as long as it says.
const FILE = `/v1/links/${id('https://hubcloud.ist/drive/a')}`;
const LINK = `/v1/links/${id('https://hblinks.lol/archives/1')}`;

// An engine that answers each function as the test says.
const answers = {
  scrapeListing: () => ({ posts: [], hasNextPage: false }),
  searchPosts: () => ({ posts: [], hasNextPage: false }),
  scrapePost: () => ({ post: { url: 'https://new10.hdhub4u.cl/show/', title: 'Show', year: null, imdbId: null, posterUrl: null, publishedAt: null }, sections: [] }),
  expand: () => ({ links: [], title: null, sections: [] }),
  resolve: () => ({ filename: 'a.mkv', sizeBytes: 1, downloads: [] }),
};
const engineFor = () => {
  const fake = fakeEngine(() => {});
  for (const name of Object.keys(answers)) {
    const call = fake.engine[name];
    fake.engine[name] = async (...args) => {
      await call(...args);
      return answers[name]();
    };
  }
  return fake;
};

describe('the cache', () => {
  it('answers a repeat without asking the engine, and tells the client for how long', async (t) => {
    const { engine, calls } = engineFor();
    const server = await app(engine);
    t.after(() => server.close());
    const routes = {
      '/v1/sites/hdhub4u/posts': 300,
      '/v1/sites/hdhub4u/search?q=dexter': 600,
      '/v1/sites/hdhub4u/posts/show': 900,
      [LINK]: 3600,
      [FILE]: 300,
    };

    for (const [url, maxAge] of Object.entries(routes)) {
      const first = await server.inject(url);
      const repeat = await server.inject(url);
      assert.equal(first.statusCode, 200, url);
      assert.deepEqual(repeat.json(), first.json(), url);
      // The time left, rounded down: the full time, or a second less once the clock moved.
      assert.ok([`public, max-age=${maxAge}`, `public, max-age=${maxAge - 1}`].includes(first.headers['cache-control']), url);
      assert.match(repeat.headers['cache-control'], /^public, max-age=\d+$/, url);
    }
    assert.equal(calls.length, Object.keys(routes).length);
  });

  it('keeps each URL apart: another page or query is read', async (t) => {
    const { engine, calls } = engineFor();
    const server = await app(engine);
    t.after(() => server.close());

    for (const url of ['/v1/sites/hdhub4u/posts', '/v1/sites/hdhub4u/posts?pageToken=2', '/v1/sites/4khdhub/posts']) await server.inject(url);

    assert.equal(calls.length, 3);
  });

  it('answers from the cache a URL that asks the same: a query the route does not read, its query in another order', async (t) => {
    const { engine, calls } = engineFor();
    const server = await app(engine);
    t.after(() => server.close());
    const asks = {
      '/v1/sites/hdhub4u/posts?pageToken=2': ['/v1/sites/hdhub4u/posts?pageToken=2&x=1', '/v1/sites/hdhub4u/posts?x=1&pageToken=2'],
      '/v1/sites/hdhub4u/search?q=dexter&pageToken=2': ['/v1/sites/hdhub4u/search?pageToken=2&q=dexter', '/v1/sites/hdhub4u/search?q=dexter&pageToken=2&y'],
      '/v1/sites/hdhub4u/posts/show': ['/v1/sites/hdhub4u/posts/show?x=1', '/v1/sites/hdhub4u/posts/%73how'],
      [LINK]: [`${LINK}?x=1`],
      [FILE]: [`${FILE}?x=1`],
    };

    for (const [url, same] of Object.entries(asks)) {
      for (const each of [url, ...same]) assert.equal((await server.inject(each)).statusCode, 200, each);
    }

    assert.equal(calls.length, Object.keys(asks).length);
  });

  it('keeps no error: the next request asks the engine again', async (t) => {
    let tries = 0;
    const { engine, calls } = fakeEngine(() => {
      if (++tries === 1) throw new EngineError('transient', 'hubcloud.ist did not answer within 8000 ms');
      return { filename: 'a.mkv', sizeBytes: 1, downloads: [] };
    });
    const server = await app(engine);
    t.after(() => server.close());

    const failed = await server.inject(FILE);
    const retried = await server.inject(FILE);

    assert.equal(failed.statusCode, 504);
    assert.equal(failed.headers['cache-control'], undefined);
    assert.equal(retried.statusCode, 200);
    assert.equal(calls.length, 2);
  });

  it('reads the sites when Redis fails: a cache that fails is a miss, not an error', async (t) => {
    const { engine, calls } = engineFor();
    const down = { get: async () => { throw new Error('fetch failed'); }, set: async () => { throw new Error('fetch failed'); } };
    const server = await app(engine, { redis: down });
    t.after(() => server.close());

    const first = await server.inject(FILE);
    const repeat = await server.inject(FILE);

    assert.deepEqual([first.statusCode, repeat.statusCode], [200, 200]);
    assert.match(first.headers['cache-control'], /^public, max-age=(299|300)$/);
    assert.equal(calls.length, 2);
  });

  it('reads the sites on every request without Redis', async (t) => {
    const { engine, calls } = engineFor();
    const server = await app(engine, { redis: null });
    t.after(() => server.close());

    for (let i = 0; i < 2; i++) assert.equal((await server.inject(FILE)).statusCode, 200);

    assert.equal(calls.length, 2);
  });

  it('keeps each answer until it expires, under the deployment\'s keys only', async (t) => {
    const { engine } = engineFor();
    const redis = fakeRedis();
    const server = await app(engine, { redis });
    t.after(() => server.close());

    await server.inject(FILE);

    const [[key, value]] = redis.kept;
    assert.match(key, /^local:\["\/v1\/links\/:link",/);
    assert.ok(Math.abs(JSON.parse(value).expiresAt - (Date.now() + 300_000)) < 5000);
  });

  // Makes every kept answer stale: fresh until a minute ago, stale until `staleUntil`.
  const staleAll = (redis, staleUntil = Date.now() + 60_000) => {
    for (const [key, value] of redis.kept) redis.kept.set(key, JSON.stringify({ ...JSON.parse(value), expiresAt: Date.now() - 60_000, staleUntil }));
  };
  // The background read: the fakes answer within a turn of the event loop.
  const settled = () => new Promise((resolve) => setImmediate(resolve));

  it('answers a stale answer at once, and reads the sites again after it', async (t) => {
    const { engine, calls } = engineFor();
    const redis = fakeRedis();
    const server = await app(engine, { redis });
    t.after(() => server.close());
    const routes = ['/v1/sites/hdhub4u/posts', '/v1/sites/hdhub4u/search?q=dexter', '/v1/sites/hdhub4u/posts/show', LINK];
    for (const url of routes) await server.inject(url);
    staleAll(redis);

    for (const url of routes) {
      const stale = await server.inject(url);
      assert.equal(stale.statusCode, 200, url);
      assert.equal(stale.headers['cache-control'], 'public, max-age=0', url);
    }
    await settled();

    assert.equal(calls.length, routes.length * 2);
    for (const [, value] of redis.kept) assert.ok(JSON.parse(value).expiresAt > Date.now());
  });

  it('keeps a stale answer when the sites fail to answer again', async (t) => {
    let tries = 0;
    const { engine } = fakeEngine(() => {
      if (++tries > 1) throw new EngineError('transient', 'new10.hdhub4u.cl did not answer within 8000 ms');
      return { posts: [], hasNextPage: false };
    });
    const redis = fakeRedis();
    const server = await app(engine, { redis });
    t.after(() => server.close());
    await server.inject('/v1/sites/hdhub4u/posts');
    staleAll(redis);
    const [[, before]] = redis.kept;

    assert.equal((await server.inject('/v1/sites/hdhub4u/posts')).statusCode, 200);
    await settled();

    assert.equal(tries, 2);
    assert.equal(redis.kept.values().next().value, before);
  });

  it('never answers a file stale, its downloads expire: it is read again first', async (t) => {
    const { engine } = engineFor();
    const redis = fakeRedis();
    const server = await app(engine, { redis });
    t.after(() => server.close());
    await server.inject(FILE);

    const [[, value]] = redis.kept;
    assert.equal(JSON.parse(value).staleUntil, JSON.parse(value).expiresAt);
  });

  it('reads the sites first for an answer past its stale time', async (t) => {
    const { engine, calls } = engineFor();
    const redis = fakeRedis();
    const server = await app(engine, { redis });
    t.after(() => server.close());
    await server.inject('/v1/sites/hdhub4u/posts');
    staleAll(redis, Date.now() - 1);

    const answer = await server.inject('/v1/sites/hdhub4u/posts');

    assert.equal(calls.length, 2);
    assert.match(answer.headers['cache-control'], /^public, max-age=(299|300)$/);
  });
});

describe('redisFromEnv', () => {
  it('is Upstash with the Vercel integration\'s variables, and none without them', () => {
    assert.equal(redisFromEnv({}), null);
    assert.equal(redisFromEnv({ KV_REST_API_URL: 'https://a.upstash.io' }), null);
    assert.equal(typeof redisFromEnv({ KV_REST_API_URL: 'https://a.upstash.io', KV_REST_API_TOKEN: 't' }).get, 'function');
  });
});
