const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const maxOrderQuantity = 2147483647;

function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

/** Shape validation only. Auth, product existence, and persistence belong to the API. */
export function validateOrderInput(input) {
  const fields = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, fields: { order: 'Provide an order object.' } };
  }
  const reference = typeof input.reference === 'string' ? input.reference.trim() : '';
  if (!reference) fields.reference = 'Enter an order reference.';
  if (!isDate(input.promisedDate)) fields.promisedDate = 'Use a valid date in YYYY-MM-DD format.';
  if (Object.hasOwn(input, 'customerId') && (typeof input.customerId !== 'string' || !uuid.test(input.customerId))) {
    fields.customerId = 'Use a valid customer ID.';
  }

  const items = [];
  const seen = new Set();
  if (!Array.isArray(input.items) || input.items.length === 0) {
    fields.items = 'Add at least one product.';
  } else {
    for (let index = 0; index < input.items.length; index++) {
      const row = input.items[index];
      const path = 'items.' + index;
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        fields[path] = 'Provide a product row.';
        continue;
      }
      const productId = typeof row.productId === 'string' ? row.productId.toLowerCase() : '';
      if (!uuid.test(productId)) fields[path + '.productId'] = 'Select a valid product.';
      else if (seen.has(productId)) fields[path + '.productId'] = 'Add each product only once.';
      else seen.add(productId);

      if (!Number.isInteger(row.orderedQty) || row.orderedQty < 1 || row.orderedQty > maxOrderQuantity) {
        fields[path + '.orderedQty'] = 'Enter a whole number between 1 and 2,147,483,647.';
      }
      items.push({ productId, orderedQty: row.orderedQty });
    }
  }
  if (Object.keys(fields).length) return { ok: false, fields };
  return {
    ok: true,
    value: { reference, promisedDate: input.promisedDate, items,
      ...(Object.hasOwn(input, 'customerId') ? { customerId: input.customerId.toLowerCase() } : {}) }
  };
}
