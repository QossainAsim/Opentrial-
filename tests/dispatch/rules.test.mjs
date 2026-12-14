import assert from 'node:assert/strict';
import test from 'node:test';
import { manifestItems, shipmentTransition } from '../../apps/api/src/dispatch/rules.mjs';

const itemId = 'd4b418c2-dc48-4e3f-b901-2116a031be71';

test('a load must be sealed before dispatch and cannot be cancelled after dispatch', () => {
  assert.equal(shipmentTransition('open', 'seal', 1), 'sealed');
  assert.equal(shipmentTransition('sealed', 'dispatch', 1), 'dispatched');
  assert.equal(shipmentTransition('sealed', 'cancel', 1), 'cancelled');
  assert.throws(() => shipmentTransition('open', 'dispatch', 1), { code: 'INVALID_SHIPMENT_STATE' });
  assert.throws(() => shipmentTransition('dispatched', 'cancel', 1), { code: 'INVALID_SHIPMENT_STATE' });
  assert.throws(() => shipmentTransition('open', 'seal', 0), { code: 'EMPTY_MANIFEST' });
  assert.throws(() => shipmentTransition('open', ['seal'], 0), { code: 'INVALID_SHIPMENT_ACTION' });
  assert.throws(() => shipmentTransition('open', '__proto__', 1), { code: 'INVALID_SHIPMENT_ACTION' });
});

test('manifest replacement accepts an empty list and validates quantities and duplicate IDs', () => {
  assert.equal(manifestItems([]).size, 0);
  assert.equal(manifestItems([{ orderItemId: itemId, quantity: 50 }]).get(itemId), 50);
  for (const quantity of [0, -1, 1.5, '50', 2147483648]) {
    assert.throws(() => manifestItems([{ orderItemId: itemId, quantity }]), { code: 'INVALID_MANIFEST' });
  }
  assert.throws(() => manifestItems([{ orderItemId: 'bad', quantity: 50 }]), { code: 'INVALID_ID' });
  assert.throws(() => manifestItems([
    { orderItemId: itemId, quantity: 50 }, { orderItemId: itemId.toUpperCase(), quantity: 10 },
  ]), { code: 'INVALID_MANIFEST' });
});
