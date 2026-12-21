import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createDispatchApi } from '../../apps/api/src/dispatch/gateway.mjs';
import { createDemoFixture, demoActor } from './demo-fixture.mjs';

const webRoot = new URL('../../apps/web/dist/', import.meta.url);
const assetTypes = { css: 'text/css', js: 'text/javascript' };

export async function startDispatchPreview({ databaseUrl, port = 0 }) {
  const index = await readFile(new URL('index.html', webRoot));
  const fixture = await createDemoFixture(databaseUrl);
  const dispatch = createDispatchApi({ ...fixture, readSession: async () => demoActor });
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url, originFor(server));
      if (incoming.method === 'GET' && url.pathname === '/') {
        outgoing.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(index);
        return;
      }
      const asset = /^\/assets\/([\w-]+\.(css|js))$/.exec(url.pathname);
      if (incoming.method === 'GET' && asset) {
        const content = await readFile(new URL(`assets/${asset[1]}`, webRoot));
        outgoing.writeHead(200, { 'Content-Type': assetTypes[asset[2]] }).end(content);
        return;
      }

      const body = await readBody(incoming);
      const request = new Request(url, { method: incoming.method, headers: incoming.headers, body });
      const response = await dispatch(request) ??
        (incoming.method === 'GET' ? await fixture.orderResponse(url.pathname) : null) ??
        Response.json({ error: { message: 'This preview route is unavailable.' } }, { status: 404 });
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      if (error.code !== 'BODY_TOO_LARGE') console.error(error);
      const large = error.code === 'BODY_TOO_LARGE';
      outgoing.writeHead(large ? 413 : 500, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: { message: large ? 'The request is too large.' : 'The preview could not complete the request.' } }));
    }
  });

  try {
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  } catch (error) {
    await fixture.close();
    throw error;
  }
  return {
    url: originFor(server),
    async close() {
      try { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
      finally { await fixture.close(); }
    },
  };
}

function originFor(server) {
  return `http://127.0.0.1:${server.address().port}`;
}

async function readBody(incoming) {
  if (incoming.method === 'HEAD' || incoming.method === 'GET') return undefined;
  const chunks = [];
  let length = 0;
  for await (const chunk of incoming.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 64 * 1024) {
      incoming.resume();
      throw Object.assign(new Error('Request body is too large.'), { code: 'BODY_TOO_LARGE' });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const preview = await startDispatchPreview({ databaseUrl: process.env.ORDERTRAIL_TEST_DATABASE_URL, port: 6173 });
  console.log(`Dispatch preview ready at ${preview.url}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
    await preview.close();
    process.exitCode = 0;
  });
}
