import { requestKey } from './replay.mjs';
import { DispatchError } from './rules.mjs';

// The application supplies the actor from its verified session. A null response
// means the incoming request belongs to another module.
export function createDispatchHandler(service, { appOrigin } = {}) {
  const configuredOrigin = appOrigin === undefined ? undefined : new URL(appOrigin).origin;
  return async (request, actor) => {
    const url = new URL(request.url);
    const atRoot = url.pathname === '/api/shipments';
    const member = /^\/api\/shipments\/([^/]+)\/(items|transition|delivery)$/.exec(url.pathname);
    if (!atRoot && !member) return null;

    try {
      if (!actor?.id) throw new DispatchError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.');
      if (actor.role !== 'dispatch') throw new DispatchError(403, 'FORBIDDEN', 'A dispatch account is required.');

      const method = request.method;
      if (atRoot && method === 'GET') {
        return Response.json({ items: await service.list(url.searchParams.get('orderId')) });
      }
      const open = atRoot && method === 'POST';
      const replace = member?.[2] === 'items' && method === 'PUT';
      const change = member?.[2] === 'transition' && method === 'POST';
      const delivery = member?.[2] === 'delivery' && method === 'POST';
      if (!open && !replace && !change && !delivery) {
        const allow = atRoot ? 'GET, POST' : member[2] === 'items' ? 'PUT' : 'POST';
        return Response.json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'This method is not available.' } }, {
          status: 405, headers: { Allow: allow },
        });
      }
      const origin = request.headers.get('origin');
      if ((origin !== null && origin !== (configuredOrigin ?? url.origin)) ||
          (origin === null && request.headers.get('sec-fetch-site') === 'cross-site')) {
        throw new DispatchError(403, 'FORBIDDEN', 'Submit requests from the application.');
      }
      const key = requestKey(request.headers.get('idempotency-key'));
      const input = await jsonInput(request);
      if (open) return Response.json(await service.open(actor.id, input, key), { status: 201 });
      if (replace) return Response.json(await service.replaceManifest(actor.id, member[1], input.items, key));
      if (delivery) return Response.json(await service.recordDelivery(actor.id, member[1], input, key));
      return Response.json(await service.transition(actor.id, member[1], input.action, key));
    } catch (error) {
      if (!(error instanceof DispatchError)) throw error;
      const { status, code, message, details } = error;
      return Response.json({ error: { code, message, ...(details ? { details } : {}) } }, { status });
    }
  };
}

async function jsonInput(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new DispatchError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send a JSON request.');
  }
  let input;
  try { input = await request.json(); }
  catch { throw new DispatchError(400, 'INVALID_JSON', 'Send valid JSON.'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new DispatchError(422, 'INVALID_FIELDS', 'Send a JSON object.');
  }
  return input;
}
