import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createOrderTrailApp } from '../../apps/api/src/app.mjs';
import { createDemoFixture, demoActor } from './demo-fixture.mjs';

const webRoot = new URL('../../apps/web/dist/', import.meta.url);
export async function startDispatchPreview({ databaseUrl, port = 0, readSession = async () => demoActor, releaseCommit }) {
  await readFile(new URL('index.html', webRoot));
  const fixture = await createDemoFixture(databaseUrl);
  const handle = createOrderTrailApp({ ...fixture, readSession, releaseCommit });
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url, originFor(server));
      const body = await readBody(incoming);
      const request = new Request(url, { method: incoming.method, headers: incoming.headers, body });
      const response = await handle(request);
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
    addAcceptedOutput: fixture.addAcceptedOutput,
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
