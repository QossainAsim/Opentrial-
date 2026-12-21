export class DispatchError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const states = {
  seal: { from: ['open'], next: 'sealed' },
  dispatch: { from: ['sealed'], next: 'dispatched' },
  cancel: { from: ['open', 'sealed'], next: 'cancelled' },
};

export function shipmentTransition(status, action, itemCount) {
  if (typeof action !== 'string' || !Object.hasOwn(states, action)) {
    throw new DispatchError(422, 'INVALID_SHIPMENT_ACTION', 'Choose seal, dispatch or cancel.');
  }
  const { from, next } = states[action];
  if (!from.includes(status)) {
    throw new DispatchError(409, 'INVALID_SHIPMENT_STATE', `A ${status} shipment cannot be changed using ${action}.`);
  }
  if (action === 'seal' && itemCount === 0) {
    throw new DispatchError(409, 'EMPTY_MANIFEST', 'Add at least one item before sealing the load.');
  }
  return next;
}

export function manifestItems(items) {
  if (!Array.isArray(items)) throw new DispatchError(422, 'INVALID_MANIFEST', 'Provide an array of shipment items.');
  const byId = new Map();
  for (const item of items) {
    const id = validId(item?.orderItemId);
    if (byId.has(id) || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 2147483647) {
      throw new DispatchError(422, 'INVALID_MANIFEST', 'Use one positive whole quantity per order item.');
    }
    byId.set(id, item.quantity);
  }
  return byId;
}

export function deliveryInput(input) {
  const receiverName = typeof input?.receiverName === 'string' ? input.receiverName.trim() : '';
  const notes = input?.notes === undefined ? '' : input.notes;
  if (!receiverName || receiverName.length > 100 || typeof notes !== 'string' || notes.length > 2000) {
    throw new DispatchError(422, 'INVALID_DELIVERY_RECEIPT', 'Enter a receiver name up to 100 characters and notes up to 2,000 characters.');
  }
  if (!Array.isArray(input?.items) || input.items.length === 0) {
    throw new DispatchError(422, 'INVALID_DELIVERY_RECEIPT', 'Provide a delivery count for every manifest item.');
  }
  const items = new Map();
  for (const item of input.items) {
    const id = validId(item?.orderItemId);
    const counts = [item.deliveredQty, item.damagedQty, item.missingQty];
    if (items.has(id) || counts.some((qty) => !Number.isInteger(qty) || qty < 0 || qty > 2147483647)
      || counts.every((qty) => qty === 0)) {
      throw new DispatchError(422, 'INVALID_DELIVERY_RECEIPT', 'Use one positive total of nonnegative whole counts per manifest item.');
    }
    items.set(id, { deliveredQty: item.deliveredQty, damagedQty: item.damagedQty, missingQty: item.missingQty });
  }
  return { receiverName, notes: notes.trim(), items };
}

export function validId(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
    throw new DispatchError(422, 'INVALID_ID', 'Provide a valid UUID.');
  }
  return id.toLowerCase();
}
