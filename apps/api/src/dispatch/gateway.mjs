import { createDispatchHandler } from './http.mjs';
import { createDispatchService } from './service.mjs';

/** Mount in the shared server before the API's 404 response. */
export function createDispatchApi({ pool, appendOrderEvent, readSession, appOrigin }) {
  if (typeof readSession !== 'function') throw new TypeError('Supply the shared session reader.');
  const route = createDispatchHandler(createDispatchService({ pool, appendOrderEvent }), { appOrigin });
  return async (request) => {
    const path = new URL(request.url).pathname;
    if (path !== '/api/shipments' && !path.startsWith('/api/shipments/')) return null;
    const result = await route(request, await readSession(request));
    if (!result) return null;
    result.headers.set('Cache-Control', 'no-store');
    return result;
  };
}
