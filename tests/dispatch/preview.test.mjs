import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTracking } from '../../apps/web/src/orders/tracking-api.mjs';
import { customerId, demoActor, orderId } from './demo-fixture.mjs';
import { deliveryPhoto, deliveryUpload, signedDeliverySlip } from './delivery-files.mjs';
import { startDispatchPreview } from './preview-server.mjs';

const databaseUrl = process.env.ORDERTRAIL_TEST_DATABASE_URL;

test('dispatch saves delivery evidence privately across the two-truck workflow', {
  skip: !databaseUrl && 'Set ORDERTRAIL_TEST_DATABASE_URL to run the preview checks.',
}, async (t) => {
  const customer = { id: '3b1fe849-6a85-4464-9f7a-33867f8d0010', role: 'customer', customerId };
  const other = { ...customer, id: '3b1fe849-6a85-4464-9f7a-33867f8d0011', customerId: '3b1fe849-6a85-4464-9f7a-33867f8d0012' };
  const sessions = { 'session=dispatch': demoActor, 'session=owner': customer, 'session=other': other };
  const preview = await startDispatchPreview({ databaseUrl, releaseCommit: 'fixture-build', readSession: async (request) => {
    const cookie = request.headers.get('cookie');
    return Object.hasOwn(sessions, cookie) ? sessions[cookie] : null;
  } });
  t.after(() => preview.close());
  const read = (path, session = 'dispatch') => fetch(preview.url + path, { headers: { Cookie: `session=${session}` } });
  const write = (method, path, key, body) => fetch(preview.url + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key, Origin: preview.url, Cookie: 'session=dispatch' },
    body: JSON.stringify(body),
  });
  const health = await read('/api/healthz', 'expired');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok', commit: 'fixture-build' });
  assert.match(await (await read('/')).text(), /Dispatch desk/);
  const trackingPage = await read(`/track/${orderId}`, 'owner');
  assert.equal(trackingPage.status, 200);
  const assetPath = /src="(\/assets\/[^" ]+\.js)"/.exec(await trackingPage.text())?.[1];
  assert.ok(assetPath);
  assert.equal((await read(assetPath)).status, 200);
  assert.equal((await read('/assets/missing.js')).status, 404);
  const queue = await (await read('/api/orders?status=confirmed')).json();
  assert.equal(queue.items[0].id, orderId);
  const order = await (await read(`/api/orders/${orderId}`)).json();
  const item = order.items[0];
  assert.equal(item.readyToLoad, 60);
  const open = await write('POST', '/api/shipments', 'open', { orderId, truckCode: 'TRK-042', destination: 'Northline dock' });
  assert.equal(open.status, 201);
  const { id } = await open.json();
  const shipment = `/api/shipments/${id}`;
  const load = (quantity) => write('PUT', `${shipment}/items`, 'manifest', { items: [{ orderItemId: item.id, quantity }] });
  assert.equal((await load(65)).status, 409);
  assert.equal((await load(50)).status, 200);
  assert.equal((await write('POST', `${shipment}/transition`, 'seal', { action: 'seal' })).status, 200);
  assert.equal((await write('POST', `${shipment}/transition`, 'depart', { action: 'dispatch' })).status, 200);
  const delivery = {
    receiverName: 'Receiving clerk',
    notes: 'Staff claim file only',
    items: [{ orderItemId: item.id, deliveredQty: 48, damagedQty: 2, missingQty: 0 }],
  };
  const upload = (form, session = 'dispatch') => fetch(preview.url + `${shipment}/delivery`, {
    method: 'POST', headers: { 'Idempotency-Key': 'receipt', Origin: preview.url, Cookie: `session=${session}` }, body: form,
  });
  assert.equal((await upload(deliveryUpload(delivery), 'owner')).status, 403);
  const invalid = await upload(deliveryUpload(delivery, { photo: Buffer.from('<svg></svg>') }));
  assert.equal(invalid.status, 422);
  assert.equal((await invalid.json()).error.code, 'INVALID_DELIVERY_FILE');
  const large = await upload(deliveryUpload(delivery, { photo: Buffer.alloc(3 * 1024 * 1024 + 1) }));
  assert.equal(large.status, 413);
  assert.equal((await large.json()).error.code, 'DELIVERY_FILE_TOO_LARGE');
  const requestTooLarge = await upload(deliveryUpload(delivery, { photo: Buffer.alloc(7 * 1024 * 1024) }));
  assert.equal(requestTooLarge.status, 413);
  const duplicate = deliveryUpload(delivery);
  duplicate.append('photo', new Blob([deliveryPhoto]), 'second.png');
  assert.equal((await upload(duplicate)).status, 422);
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await upload(deliveryUpload(delivery));
    assert.equal(response.status, 200);
    const { deliveryReceipt } = await response.json();
    assert.equal(deliveryReceipt.outcome, 'delivery_exception');
    assert.deepEqual(deliveryReceipt.attachments, ['photo', 'signed-slip']);
  }
  const changed = await upload(deliveryUpload(delivery, { photo: Buffer.concat([deliveryPhoto, Buffer.from([0])]) }));
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).error.code, 'IDEMPOTENCY_KEY_REUSED');

  for (const [kind, bytes, mediaType, extension] of [
    ['photo', deliveryPhoto, 'image/png', 'png'],
    ['signed-slip', signedDeliverySlip, 'application/pdf', 'pdf'],
  ]) {
    const path = `${shipment}/delivery/evidence/${kind}`;
    assert.equal((await read(path, 'owner')).status, 403);
    assert.equal((await read(path, 'expired')).status, 401);
    const response = await read(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), mediaType);
    assert.equal(response.headers.get('content-disposition'), `attachment; filename="delivery-${kind}.${extension}"`);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  }

  const tracking = await loadTracking(orderId, { fetcher: (path) => read(path, 'owner') });
  assert.equal(tracking.kind, 'ready');
  const { toProduce, readyToLoad, loaded, dispatched } = tracking.detail.items[0];
  assert.deepEqual([toProduce, readyToLoad, loaded, dispatched], [40, 10, 0, 50]);
  assert.deepEqual(tracking.events.map((event) => event.type), ['SHIPMENT_DELIVERY_RECORDED', 'SHIPMENT_DISPATCHED']);
  assert.match(tracking.events[0].message, /48 delivered, 2 damaged, 0 missing/);
  assert.doesNotMatch(JSON.stringify(tracking.events), /Receiving clerk|Staff claim file only|actorId|attachments|signed-slip/);

  const shipments = `/api/shipments?orderId=${orderId}`;
  const staff = await (await read(shipments)).json();
  assert.equal(staff.items[0].deliveryReceipt.notes, delivery.notes);
  assert.equal((await read(shipments, 'owner')).status, 403);
  for (const path of [`/api/orders/${orderId}`, `/api/orders/${orderId}/timeline`]) {
    assert.equal((await read(path, 'other')).status, 404);
    assert.equal((await read(path, 'expired')).status, 401);
  }

  // The production module will supply this output in the team demo.
  await preview.addAcceptedOutput(40);
  const next = await write('POST', '/api/shipments', 'open-2', { orderId, truckCode: 'TRK-043', destination: 'Northline dock' });
  assert.equal(next.status, 201);
  const { id: secondId } = await next.json();
  const secondShipment = `/api/shipments/${secondId}`;
  assert.equal((await write('PUT', `${secondShipment}/items`, 'manifest-2', {
    items: [{ orderItemId: item.id, quantity: 50 }],
  })).status, 200);
  assert.equal((await write('POST', `${secondShipment}/transition`, 'seal-2', { action: 'seal' })).status, 200);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await write('POST', `${secondShipment}/transition`, 'depart-2', { action: 'dispatch' })).status, 200);
  }
  assert.equal((await write('POST', `${secondShipment}/delivery`, 'receipt-2', {
    receiverName: 'Receiving clerk', items: [{ orderItemId: item.id, deliveredQty: 50, damagedQty: 0, missingQty: 0 }],
  })).status, 200);
  assert.equal((await read(`${secondShipment}/delivery/evidence/photo`)).status, 404);

  const completed = await loadTracking(orderId, { fetcher: (path) => read(path, 'owner') });
  assert.equal(completed.kind, 'ready');
  const fullItem = completed.detail.items[0];
  assert.deepEqual([fullItem.toProduce, fullItem.readyToLoad, fullItem.loaded, fullItem.dispatched], [0, 0, 0, 100]);
  const departures = completed.events.filter((event) => event.type === 'SHIPMENT_DISPATCHED');
  const receipts = completed.events.filter((event) => event.type === 'SHIPMENT_DELIVERY_RECORDED');
  assert.equal(departures.length, 2);
  assert.equal(receipts.length, 2);
  assert.match(receipts[0].message, /50 delivered, 0 damaged, 0 missing/);
});
