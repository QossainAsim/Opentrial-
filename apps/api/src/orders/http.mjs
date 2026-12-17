import { submitOrder } from './submit-order.mjs';
import { confirmOrder } from './confirm-order.mjs';
import { readOrder, publicOrder } from './read-order.mjs';
import { listOrders } from './list-orders.mjs';

const headers = { 'Cache-Control': 'private, no-store' };
const error = (status, code, message, extra = {}) => Response.json(
  { error: { code, message } }, { status, headers: { ...headers, ...extra } },
);

// The gateway supplies the verified session actor. A null response means a route
// belongs elsewhere. Keep the gateway fallback until a list adapter is supplied.
export function createOrderHandler(repository, { appOrigin } = {}) {
  const configuredUrl = appOrigin === undefined ? undefined : new URL(appOrigin);
  if (configuredUrl && !['http:', 'https:'].includes(configuredUrl.protocol)) {
    throw new TypeError('appOrigin must be an HTTP(S) origin.');
  }
  const configuredOrigin = configuredUrl?.origin;
  return async (request, actor) => {
    const url = new URL(request.url);
    const method = request.method;
    const atRoot = url.pathname === '/api/orders';
    const member = /^\/api\/orders\/([^/]+)(?:\/(confirm|timeline))?$/.exec(url.pathname);
    if (!atRoot && !member) return null;
    if (atRoot && method === 'GET') {
      if (typeof repository.listOrders !== 'function') return null;
      const result = await listOrders({ actor, params: url.searchParams, repository });
      return Response.json(result.body, { status: result.status, headers });
    }
    const suffix = member?.[2];
    const write = atRoot || suffix === 'confirm';
    const expected = write ? 'POST' : 'GET';
    if (method !== expected) {
      return error(405, 'METHOD_NOT_ALLOWED', 'This method is not available.', {
        Allow: atRoot ? 'GET, POST' : expected,
      });
    }

    if (!actor?.id) return error(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.');
    if (write) {
      const allowed = atRoot ? ['customer', 'sales'] : ['sales'];
      if (!allowed.includes(actor.role)) return error(403, 'FORBIDDEN', 'You cannot perform this order action.');
      const origin = request.headers.get('origin');
      if ((origin !== null && origin !== (configuredOrigin ?? url.origin)) ||
          (origin === null && request.headers.get('sec-fetch-site') === 'cross-site')) {
        return error(403, 'FORBIDDEN', 'Submit requests from the application.');
      }
      if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return error(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send a JSON request.');
      }
      let input;
      try { input = await request.json(); }
      catch { return error(400, 'INVALID_JSON', 'Send valid JSON.'); }
      const key = request.headers.get('idempotency-key');
      const result = atRoot
        ? await submitOrder({ actor, key, input, repository })
        : await confirmOrder({ actor, orderId: member[1], key, input, repository });
      // The HTTP contract exposes order fields, not arbitrary repository fields.
      const body = result.status < 300 ? publicOrder(result.body) : result.body;
      return Response.json(body, { status: result.status, headers });
    }

    const result = await readOrder({ actor, orderId: member[1], timeline: suffix === 'timeline', repository });
    return Response.json(result.body, { status: result.status, headers });
  };
}
