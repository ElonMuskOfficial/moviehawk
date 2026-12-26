import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { connect } from 'node:http2';
import * as zlib from 'node:zlib';

const origin = 'https://two.vegadrive.me';
const defaultId = 'j5QHZC6xTbc4';

// Chrome DevTools request headers for the file page's JSON fetch, excluding cookies.
const apiHeaders = {
  'sec-ch-ua-platform': '"Windows"',
  'cache-control': 'no-cache',
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
  accept: 'application/json',
  'sec-ch-ua': '"Google Chrome";v="159", "Not/A)Brand";v="8", "Chromium";v="159"',
  'sec-ch-ua-mobile': '?0',
  'accept-encoding': zlib.zstdDecompressSync ? 'gzip, deflate, br, zstd' : 'gzip, deflate, br',
  'accept-language': 'en-US,en;q=0.9',
  pragma: 'no-cache',
  priority: 'u=1, i',
  'sec-fetch-dest': 'empty',
  'sec-fetch-mode': 'cors',
  'sec-fetch-site': 'same-origin',
};

async function getHttp2(endpoint, requestHeaders, signal) {
  const session = connect(endpoint.origin);
  session.on('error', error => console.error(error.message));
  try {
    const request = session.request({
      ':authority': endpoint.host, ':method': 'GET', ':path': endpoint.pathname, ':scheme': 'https',
      ...requestHeaders,
    }, { signal });
    request.end();
    const [headers] = await once(request, 'response');
    const alpn = session.alpnProtocol;
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const encoding = headers['content-encoding'] ?? 'identity';
    const decode = {
      identity: data => data, gzip: zlib.gunzipSync, deflate: zlib.inflateSync,
      br: zlib.brotliDecompressSync, zstd: zlib.zstdDecompressSync,
    }[encoding];
    if (!decode) throw new Error('Unsupported encoding: ' + encoding);
    const response = new Response(decode(Buffer.concat(chunks)), {
      status: headers[':status'],
      headers: Object.entries(headers).filter(([name]) => !name.startsWith(':')),
    });
    return { alpn, response };
  } finally {
    session.destroy();
  }
}

async function check(id) {
  const url = new URL('/api/file/' + id, origin);
  const headers = { ...apiHeaders, referer: origin + '/s/' + id };
  try {
    const { response, alpn } = await getHttp2(url, headers, AbortSignal.timeout(15_000));
    return { id, alpn, status: response.status, type: response.headers.get('content-type'),
      challenge: response.headers.get('cf-mitigated') };
  } catch (error) {
    return { id, error: error.code ?? error.name };
  }
}

let result;
export function installDiagnostic(app) {
  app.get('/v1/runtime-http2-check', async (request, reply) => {
    reply.header('cache-control', 'private, no-store');
    const key = createHash('sha256').update(request.headers['x-runtime-check'] ?? '').digest('hex');
    if (Date.now() > 1798269739646 || key !== '3001716676944fe14462ee2d2ce72fd297f5eee5cce0403730ed9baff1345ae2') {
      return reply.callNotFound();
    }
    result ??= Promise.all([defaultId, '2WdhhFFQ9qvp'].map(check));
    return { env: process.env.VERCEL_ENV, region: process.env.VERCEL_REGION,
      sha: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 8), node: process.version,
      encoding: apiHeaders['accept-encoding'], upstream: await result };
  });
}
