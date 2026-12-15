import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateOrderInput } from './order-input.mjs';

const chairs = '12345678-1234-1234-1234-123456789abc';
const tables = '12345678-1234-1234-1234-123456789abd';
const valid = { reference: '  DEMO-100 ', promisedDate: '2026-12-22',
  items: [{ productId: chairs, orderedQty: 100 }, { productId: tables, orderedQty: 5 }] };

test('accepts a multi-product order and normalizes the reference', () => {
  assert.deepEqual(validateOrderInput(valid),
    { ok: true, value: { ...valid, reference: 'DEMO-100' } });
});

test('rejects duplicate product IDs regardless of case', () => {
  const result = validateOrderInput({ ...valid, items: [valid.items[0], { productId: chairs.toUpperCase(), orderedQty: 1 }] });
  assert.ok(result.fields['items.1.productId']);
});

test('accepts the PostgreSQL integer boundary and rejects invalid or overflowing quantities', () => {
  assert.equal(validateOrderInput({ ...valid, items: [{ productId: chairs, orderedQty: 2147483647 }] }).ok, true);
  for (const qty of [0, -1, 1.5, '100', 2147483648, Number.MAX_SAFE_INTEGER + 1]) {
    const result = validateOrderInput({ ...valid, items: [{ productId: chairs, orderedQty: qty }] });
    assert.ok(result.fields['items.0.orderedQty']);
  }
});

test('rejects impossible dates, malformed IDs, missing references, and empty orders', () => {
  assert.ok(validateOrderInput({ ...valid, promisedDate: '2026-02-29' }).fields.promisedDate);
  assert.ok(validateOrderInput({ ...valid, customerId: 1 }).fields.customerId);
  assert.ok(validateOrderInput({ ...valid, items: [{ productId: 'not-a-uuid', orderedQty: 1 }] }).fields['items.0.productId']);
  assert.ok(validateOrderInput({ ...valid, reference: ' ' }).fields.reference);
  assert.ok(validateOrderInput({ ...valid, items: [] }).fields.items);
});
