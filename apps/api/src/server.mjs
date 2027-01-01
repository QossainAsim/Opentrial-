import { access } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createOrderTrailApp } from './app.mjs';
import { parseAppOrigin } from './customer-sales/runtime.mjs';
import { listenOrderTrail } from './http-server.mjs';

const runtimePath = process.env.ORDERTRAIL_RUNTIME_MODULE;
if (runtimePath !== undefined && !isAbsolute(runtimePath)) {
  throw new Error('ORDERTRAIL_RUNTIME_MODULE must be an absolute path.');
}

const appOrigin = parseAppOrigin(process.env.APP_ORIGIN);

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error('PORT must be an integer between 0 and 65535.');
}

await access(new URL('../../web/dist/index.html', import.meta.url));
const { createRuntime } = runtimePath
  ? await import(pathToFileURL(runtimePath))
  : await import('./customer-sales/runtime.mjs');
const runtime = await createRuntime();
let listener;
try {
  const handle = createOrderTrailApp({ ...runtime, appOrigin: appOrigin.origin });
  listener = await listenOrderTrail({ handle, host: '0.0.0.0', port, appOrigin: appOrigin.origin });
} catch (error) {
  await runtime.close();
  throw error;
}

console.log(`OrderTrail listening on port ${listener.port}`);
async function shutdown() {
  try {
    await listener.close();
  } finally {
    await runtime.close();
  }
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
