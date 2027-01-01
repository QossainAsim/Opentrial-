export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function request(path, options = {}) {
  const response = await fetch(`/api${path}`, { ...options, credentials: 'same-origin' });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, data?.error?.message ?? 'The server could not complete the request.');
  if (data === null) throw new ApiError(502, 'The server did not return the expected data.');
  return data;
}

const shipment = (id) => `/shipments/${encodeURIComponent(id)}`;

export const api = {
  orders: (signal) => request('/orders?status=confirmed', { signal }),
  order: (id, signal) => request(`/orders/${encodeURIComponent(id)}`, { signal }),
  loads: (id, signal) => request(`/shipments?orderId=${encodeURIComponent(id)}`, { signal }),
  create: () => ({ method: 'POST', path: '/shipments' }),
  manifest: (id) => ({ method: 'PUT', path: `${shipment(id)}/items` }),
  transition: (id) => ({ method: 'POST', path: `${shipment(id)}/transition` }),
  delivery: (id) => ({ method: 'POST', path: `${shipment(id)}/delivery` }),
  evidenceUrl: (id, kind) => `/api${shipment(id)}/delivery/evidence/${encodeURIComponent(kind)}`,
  write: ({ method, path }, body, key, files = {}) => {
    const headers = { 'Idempotency-Key': key };
    const json = JSON.stringify(body);
    const parts = Object.entries(files).filter(([, file]) => file);
    if (!parts.length) {
      headers['Content-Type'] = 'application/json';
      return request(path, { method, headers, body: json });
    }
    const upload = new FormData();
    upload.set('receipt', json);
    for (const [kind, file] of parts) upload.set(kind, file);
    return request(path, { method, headers, body: upload });
  },
};
