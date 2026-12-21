const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function loadTracking(orderId, { signal, fetcher = fetch } = {}) {
  if (typeof orderId !== 'string' || !uuid.test(orderId)) return { kind: 'missing' };
  const path = '/api/orders/' + orderId;
  const get = url => fetcher(url, { credentials: 'same-origin', cache: 'no-store', signal });
  const [order, timeline] = await Promise.all([get(path), get(path + '/timeline')]);
  const responses = [order, timeline];
  if (responses.some(r => r.status === 401)) return { kind: 'signed-out' };
  if (responses.some(r => r.status === 403 || r.status === 404)) return { kind: 'missing' };
  if (responses.some(r => !r.ok)) return { kind: 'error' };
  const [detail, history] = await Promise.all([order.json(), timeline.json()]);
  if (typeof detail?.id !== 'string' || detail.id.toLowerCase() !== orderId.toLowerCase() ||
      !Array.isArray(detail.items) || !Array.isArray(history?.items)) return { kind: 'error' };
  return { kind: 'ready', detail, events: history.items };
}
