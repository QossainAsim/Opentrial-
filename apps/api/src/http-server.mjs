import { createServer } from 'node:http';
import { once } from 'node:events';
import { maxEvidenceBytes } from './dispatch/delivery-evidence.mjs';

const maxBodyBytes = 64 * 1024;
const deliveryUpload = /^\/api\/shipments\/[a-f0-9-]{36}\/delivery$/i;

export async function listenOrderTrail({ handle, host = '127.0.0.1', port = 0, appOrigin }) {
  const server = createServer(async (incoming, outgoing) => {
    try {
      const base = appOrigin ?? `http://${host}:${server.address().port}`;
      const url = new URL(incoming.url, base);
      if (!incoming.url.startsWith('/') || url.origin !== new URL(base).origin) {
        incoming.resume();
        sendError(outgoing, 400, 'The request URL is invalid.');
        return;
      }

      const request = new Request(url, {
        method: incoming.method,
        headers: incoming.headers,
        body: await readBody(incoming, url.pathname),
      });
      const response = await handle(request);
      const headers = Object.fromEntries(response.headers);
      const cookies = response.headers.getSetCookie();
      if (cookies.length) headers['set-cookie'] = cookies;
      const body = response.body ? Buffer.from(await response.arrayBuffer()) : undefined;
      outgoing.writeHead(response.status, headers).end(body);
    } catch (error) {
      if (outgoing.destroyed) return;
      if (error.code === 'BODY_TOO_LARGE') {
        sendError(outgoing, 413, 'The request is too large.');
        return;
      }
      console.error('OrderTrail request failed:', error.code ?? error.name ?? 'Error');
      sendError(outgoing, 500, 'OrderTrail could not complete the request.');
    }
  });

  server.listen(port, host);
  await once(server, 'listening');
  return {
    port: server.address().port,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

async function readBody(incoming, pathname) {
  if (incoming.method === 'HEAD' || incoming.method === 'GET') return undefined;
  const mediaType = incoming.headers['content-type']?.split(';')[0].trim().toLowerCase();
  const limit = incoming.method === 'POST' && deliveryUpload.test(pathname) && mediaType === 'multipart/form-data'
    ? maxBodyBytes + 2 * maxEvidenceBytes : maxBodyBytes;
  if (Number(incoming.headers['content-length']) > limit) throw bodyTooLarge(incoming);
  const chunks = [];
  let length = 0;
  for await (const chunk of incoming.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) throw bodyTooLarge(incoming);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

function bodyTooLarge(incoming) {
  incoming.resume();
  return Object.assign(new Error('Request body is too large.'), { code: 'BODY_TOO_LARGE' });
}

function sendError(outgoing, status, message) {
  outgoing.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify({ error: { message } }));
}
