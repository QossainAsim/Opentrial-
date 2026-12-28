import { readFile } from 'node:fs/promises';
import { createDispatchApi } from './dispatch/gateway.mjs';
import { createOrderHandler } from './orders/http.mjs';
import { createHealthHandler } from './health.mjs';

const assetTypes = { css: 'text/css', js: 'text/javascript' };
const webRoot = new URL('../../web/dist/', import.meta.url);

export function createOrderTrailApp({ pool, orderRepository, appendOrderEvent, readSession, appOrigin,
  releaseCommit = process.env.RELEASE_COMMIT ?? 'development' }) {
  const dispatch = createDispatchApi({ pool, appendOrderEvent, readSession, appOrigin });
  const orders = createOrderHandler(orderRepository, { appOrigin });
  const health = createHealthHandler(pool, releaseCommit);

  return async function handle(request) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/healthz') return health(request);
    if (pathname === '/api/orders' || pathname.startsWith('/api/orders/')) {
      const response = await orders(request, await readSession(request));
      if (response) return response;
    }
    const shipment = await dispatch(request);
    if (shipment) return shipment;

    if (request.method === 'GET' || request.method === 'HEAD') {
      if (pathname === '/' || /^\/track\/[^/]+\/?$/.test(pathname)) {
        return serveFile('index.html', 'text/html', 'no-cache', request.method);
      }
      const asset = /^\/assets\/([\w-]+\.(css|js))$/.exec(pathname);
      if (asset) return serveFile(`assets/${asset[1]}`, assetTypes[asset[2]], 'public, max-age=31536000, immutable', request.method);
    }
    return notFound();
  };
}

async function serveFile(path, contentType, cacheControl, method) {
  try {
    const content = await readFile(new URL(path, webRoot));
    return new Response(method === 'HEAD' ? null : content, {
      headers: {
        'Content-Type': `${contentType}; charset=utf-8`,
        'Content-Length': String(content.length),
        'Cache-Control': cacheControl,
      },
    });
  } catch (error) {
    if (error.code === 'ENOENT') return notFound();
    throw error;
  }
}

function notFound() {
  return Response.json({ error: { code: 'NOT_FOUND', message: 'This route is unavailable.' } }, {
    status: 404, headers: { 'Cache-Control': 'no-store' },
  });
}
