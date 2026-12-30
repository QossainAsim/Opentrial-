import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createOrderTrailApp } from '../../apps/api/src/app.mjs';
import { listenOrderTrail } from '../../apps/api/src/http-server.mjs';
import { createDemoFixture, demoActor } from './demo-fixture.mjs';

const webRoot = new URL('../../apps/web/dist/', import.meta.url);
export async function startDispatchPreview({ databaseUrl, port = 0, readSession = async () => demoActor, releaseCommit }) {
  await readFile(new URL('index.html', webRoot));
  const fixture = await createDemoFixture(databaseUrl);
  let listener;
  try {
    const handle = createOrderTrailApp({ ...fixture, readSession, releaseCommit });
    listener = await listenOrderTrail({ handle, port });
  } catch (error) {
    await fixture.close();
    throw error;
  }
  return {
    url: `http://127.0.0.1:${listener.port}`,
    addAcceptedOutput: fixture.addAcceptedOutput,
    async close() {
      try { await listener.close(); }
      finally { await fixture.close(); }
    },
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const preview = await startDispatchPreview({ databaseUrl: process.env.ORDERTRAIL_TEST_DATABASE_URL, port: 6173 });
  console.log(`Dispatch preview ready at ${preview.url}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
    await preview.close();
    process.exitCode = 0;
  });
}
