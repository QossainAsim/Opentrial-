import { createServer } from 'node:http';
import { once } from 'node:events';

const maxBodyBytes = 64 * 1024;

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
        body: await readBody(incoming),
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
      console.error('OrderTrail request failed:', error);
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

async function readBody(incoming) {
  if (incoming.method === 'HEAD' || incoming.method === 'GET') return undefined;
  const chunks = [];
  let length = 0;
  for await (const chunk of incoming.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > maxBodyBytes) {
      incoming.resume();
      throw Object.assign(new Error('Request body is too large.'), { code: 'BODY_TOO_LARGE' });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

function sendError(outgoing, status, message) {
  outgoing.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify({ error: { message } }));
}
