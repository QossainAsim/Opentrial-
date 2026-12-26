const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// A new attempt is an explicit action. Retrying keeps both the key and the
// serialized body, even if the editable form has changed in the meantime.
export function prepareCustomerOrder(draft, { createKey = () => crypto.randomUUID() } = {}) {
  const body = JSON.stringify({
    reference: draft.reference,
    promisedDate: draft.promisedDate,
    items: draft.items.map(({ productId, orderedQty }) => ({
      productId,
      orderedQty: typeof orderedQty === 'string' && /^\d+$/.test(orderedQty.trim())
        ? Number(orderedQty) : orderedQty,
    })),
  });
  return Object.freeze({ body, key: createKey() });
}

export async function sendCustomerOrder(attempt, { signal, fetcher = fetch } = {}) {
  try {
    const response = await fetcher('/api/orders', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': attempt.key },
      body: attempt.body,
      signal,
    });
    if (response.status === 401) return { kind: 'signed-out' };
    if (response.status === 403) return { kind: 'forbidden' };
    if (response.status === 409) return { kind: 'conflict' };
    if (response.status === 422) {
      const error = (await response.json())?.error;
      const fields = error?.details?.fields;
      return {
        kind: 'invalid',
        fields: fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : {},
      };
    }
    if (response.status === 201) {
      const order = await response.json();
      if (typeof order?.id === 'string' && uuid.test(order.id)) return { kind: 'created', order };
    }
    // It might have committed before the connection or response failed.
    return { kind: 'retry' };
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw error;
    return { kind: 'retry' };
  }
}
