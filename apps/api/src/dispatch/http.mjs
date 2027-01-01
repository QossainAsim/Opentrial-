import { requestKey } from './replay.mjs';
import { DispatchError } from './rules.mjs';
import { checkEvidenceSize, evidenceExtensions, evidenceKinds } from './delivery-evidence.mjs';

// The application supplies the actor from its verified session. A null response
// means the incoming request belongs to another module.
export function createDispatchHandler(service, { appOrigin } = {}) {
  const configuredOrigin = appOrigin === undefined ? undefined : new URL(appOrigin).origin;
  return async (request, actor) => {
    const url = new URL(request.url);
    const atRoot = url.pathname === '/api/shipments';
    const member = /^\/api\/shipments\/([^/]+)\/(items|transition|delivery)$/.exec(url.pathname);
    const attachment = /^\/api\/shipments\/([^/]+)\/delivery\/evidence\/(photo|signed-slip)$/.exec(url.pathname);
    if (!atRoot && !member && !attachment) return null;

    try {
      if (!actor?.id) throw new DispatchError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.');
      if (actor.role !== 'dispatch') throw new DispatchError(403, 'FORBIDDEN', 'A dispatch account is required.');

      const method = request.method;
      if (attachment && method === 'GET') {
        const [, shipmentId, kind] = attachment;
        const { mediaType, content } = await service.getDeliveryEvidence(shipmentId, kind);
        return new Response(content, { headers: {
          'Content-Type': mediaType,
          'Content-Disposition': `attachment; filename="delivery-${kind}.${evidenceExtensions[mediaType]}"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        } });
      }
      if (atRoot && method === 'GET') {
        return Response.json({ items: await service.list(url.searchParams.get('orderId')) });
      }
      const open = atRoot && method === 'POST';
      const replace = member?.[2] === 'items' && method === 'PUT';
      const change = member?.[2] === 'transition' && method === 'POST';
      const delivery = member?.[2] === 'delivery' && method === 'POST';
      if (!open && !replace && !change && !delivery) {
        const allow = atRoot ? 'GET, POST' : attachment ? 'GET' : member[2] === 'items' ? 'PUT' : 'POST';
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
      if (delivery && contentType(request) === 'multipart/form-data') {
        const { input, files } = await multipartDelivery(request);
        return Response.json(await service.recordDelivery(actor.id, member[1], input, key, files));
      }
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
  if (contentType(request) !== 'application/json') {
    throw new DispatchError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send a JSON request.');
  }
  let input;
  try { input = await request.json(); }
  catch { throw new DispatchError(400, 'INVALID_JSON', 'Send valid JSON.'); }
  return jsonObject(input);
}

function jsonObject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new DispatchError(422, 'INVALID_FIELDS', 'Send a JSON object.');
  }
  return input;
}

function contentType(request) {
  return request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
}

async function multipartDelivery(request) {
  let form;
  try { form = await request.formData(); }
  catch { throw new DispatchError(400, 'INVALID_DELIVERY_FORM', 'Send a valid delivery upload.'); }
  const fields = new Set();
  for (const name of form.keys()) {
    if ((!evidenceKinds.includes(name) && name !== 'receipt') || fields.has(name)) {
      throw new DispatchError(422, 'INVALID_DELIVERY_FORM', 'Use one receipt, one delivery photo and one signed slip at most.');
    }
    fields.add(name);
  }
  const receipt = form.get('receipt');
  if (typeof receipt !== 'string') throw new DispatchError(422, 'INVALID_DELIVERY_FORM', 'Provide the delivery receipt.');
  let input;
  try { input = JSON.parse(receipt); }
  catch { throw new DispatchError(400, 'INVALID_JSON', 'Send valid receipt JSON.'); }
  jsonObject(input);
  const files = {};
  for (const kind of evidenceKinds) {
    const part = form.get(kind);
    if (part === null) continue;
    if (typeof part === 'string') throw new DispatchError(422, 'INVALID_DELIVERY_FILE', 'Provide the attachment as a file.');
    checkEvidenceSize(part.size);
    files[kind] = Buffer.from(await part.arrayBuffer());
  }
  return { input, files };
}
