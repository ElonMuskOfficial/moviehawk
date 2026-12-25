import { once } from 'node:events';
import { connect } from 'node:http2';
import * as zlib from 'node:zlib';

export const navigationHeaders = {
  'Upgrade-Insecure-Requests': '1',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
  'Sec-CH-UA': '"Google Chrome";v="159", "Not/A)Brand";v="8", "Chromium";v="159"',
  'Sec-CH-UA-Mobile': '?0',
  'Sec-CH-UA-Platform': '"Windows"',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/jxl,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
  'Accept-Encoding': zlib.zstdDecompressSync ? 'gzip, deflate, br, zstd' : 'gzip, deflate, br',
  'Accept-Language': 'en-US,en;q=0.9',
  Priority: 'u=0, i',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-User': '?1',
};

const decoders = new Map([
  ['gzip', zlib.gunzipSync], ['deflate', zlib.inflateSync],
  ['br', zlib.brotliDecompressSync], ['zstd', zlib.zstdDecompressSync],
]);
const MAX_BYTES = 8 * 1024 * 1024;

// Only VegaDrive HTML and JSON go through here. The engine supplies one deadline across redirects.
export function createVegaDriveSession(origin) {
  let client;
  function connection() {
    if (!client || client.closed || client.destroyed) {
      client = connect(origin);
      // Active streams report session errors to their own request.
      client.on('error', () => {});
    }
    return client;
  }
  return {
    fetch(input, init) {
      if (new URL(input).origin !== origin) throw new Error('Unexpected VegaDrive origin');
      return fetchVegaDrive(input, init, connection);
    },
    close() { client?.destroy(); },
  };
}

async function fetchVegaDrive(input, { headers, signal }, connection) {
  let url = new URL(input);
  for (let redirects = 0; ; redirects++) {
    const response = await get(url, headers, signal, connection);
    const location = response.headers.get('location');
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) return response;
    if (redirects >= 10) throw new Error('Too many VegaDrive redirects');
    const next = new URL(location, url);
    if (next.origin !== url.origin) throw new Error('Unexpected VegaDrive redirect origin');
    url = next;
  }
}

async function get(url, headers, signal, connection) {
  signal.throwIfAborted();
  const client = connection();
  const abort = () => client.destroy();
  signal.addEventListener('abort', abort, { once: true });
  let stream;
  try {
    stream = client.request({
      ':method': 'GET', ':authority': url.host, ':scheme': url.protocol.slice(0, -1),
      ':path': url.pathname + url.search, ...headers,
    });
    stream.end();
    const [fields] = await once(stream, 'response', { signal });
    const status = fields[':status'];
    const result = new Headers();
    for (const [name, value] of Object.entries(fields)) {
      if (name.startsWith(':')) continue;
      for (const item of [value].flat()) result.append(name, item);
    }
    let body = null;
    if (status >= 200 && status < 300 && status !== 204 && status !== 205) {
      const chunks = [];
      let length = 0;
      for await (const chunk of stream) {
        length += chunk.length;
        if (length > MAX_BYTES) throw new Error('VegaDrive page too large');
        chunks.push(chunk);
      }
      signal.throwIfAborted();
      body = Buffer.concat(chunks);
      const encoding = result.get('content-encoding');
      if (encoding && encoding !== 'identity') {
        const decode = decoders.get(encoding);
        if (!decode) throw new Error('Unsupported VegaDrive encoding: ' + encoding);
        body = decode(body, { maxOutputLength: MAX_BYTES });
      }
    }
    const response = new Response(body, { status, headers: result });
    Object.defineProperty(response, 'url', { value: url.href });
    return response;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
    stream?.close();
  }
}
