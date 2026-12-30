import { prepareCustomerOrder, sendCustomerOrder } from '../orders/intake-api.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const roles = new Set(['customer', 'sales', 'production', 'dispatch']);
export function verifiedUser(payload) {
  const u = payload?.user;
  if (!u || !uuid.test(u.id || '') || !roles.has(u.role) || typeof u.displayName !== 'string' ||
      (u.role === 'customer' ? !uuid.test(u.customerId || '') : u.customerId != null)) return null;
  return { id: u.id, role: u.role, displayName: u.displayName, customerId: u.customerId ?? null };
}

async function resultJson(response) {
  try { return await response.json(); } catch { return null; }
}

async function call(path, { fetcher = fetch, signal, method = 'GET', json, key } = {}) {
  const headers = { Accept: 'application/json' };
  if (json !== undefined) headers['Content-Type'] = 'application/json';
  if (key) headers['Idempotency-Key'] = key;
  return fetcher(path, { method, headers, credentials: 'same-origin', cache: 'no-store', signal,
    ...(json !== undefined ? { body: json } : {}) });
}

const failureKind = status => status === 401 ? 'signed-out' : status === 403 ? 'forbidden' : status === 404 ? 'missing' : 'error';

export async function readSession({ fetcher, signal } = {}) {
  try {
    const response = await call('/api/auth/me', { fetcher, signal });
    if (!response.ok) return { kind: failureKind(response.status) };
    const user = verifiedUser(await resultJson(response));
    return user ? { kind: 'ready', user } : { kind: 'error' };
  } catch (error) { if (signal?.aborted || error?.name === 'AbortError') throw error; return { kind: 'error' }; }
}

export async function signIn(email, password, { fetcher, signal } = {}) {
  try {
    const response = await call('/api/auth/login', { fetcher, signal, method: 'POST', json: JSON.stringify({ email: email.trim(), password }) });
    if (response.status === 401) return { kind: 'invalid' };
    if (response.status === 429) return { kind: 'limited' };
    if (!response.ok) return { kind: 'error' };
    const user = verifiedUser(await resultJson(response));
    return user ? { kind: 'ready', user } : { kind: 'error' };
  } catch (error) { if (signal?.aborted || error?.name === 'AbortError') throw error; return { kind: 'error' }; }
}

export async function signOut({ fetcher, signal } = {}) {
  try {
    const response = await call('/api/auth/logout', { fetcher, signal, method: 'POST', json: '{}' });
    return response.status === 204 || response.status === 401 ? { kind: 'done' } : { kind: 'error' };
  } catch (error) { if (signal?.aborted || error?.name === 'AbortError') throw error; return { kind: 'error' }; }
}

const text = value => typeof value === 'string';
const cleanProducts = row => row && uuid.test(row.id || '') && text(row.name) && text(row.sku);
const cleanCustomers = row => row && uuid.test(row.id || '') && text(row.name);
const qty = value => Number.isSafeInteger(value) && value >= 0;
const cleanOrders = row => row && uuid.test(row.id || '') && text(row.reference) && ['submitted','confirmed'].includes(row.status) &&
  ['orderedQty','toProduce','readyToLoad','loaded','dispatched'].every(key => qty(row[key])) &&
  row.toProduce + row.readyToLoad + row.loaded + row.dispatched === row.orderedQty;
async function getItems(path, valid, { fetcher, signal } = {}) {
  try {
    const response = await call(path, { fetcher, signal });
    if (!response.ok) return { kind: failureKind(response.status) };
    const data = await resultJson(response);
    if (!Array.isArray(data?.items) || !data.items.every(valid) || new Set(data.items.map(row => row.id)).size !== data.items.length) return { kind: 'error' };
    return { kind: 'ready', items: data.items };
  } catch (error) { if (signal?.aborted || error?.name === 'AbortError') throw error; return { kind: 'error' }; }
}
export const loadProducts = options => getItems('/api/products', cleanProducts, options);
export const loadCustomers = options => getItems('/api/customers', cleanCustomers, options);
export const loadOrders = (sales, options) => getItems('/api/orders' + (sales ? '?status=submitted' : ''), cleanOrders, options);

export function validateDraft(draft, { sales = false, products = [], customers = [] } = {}) {
  const errors = {};
  if (typeof draft.reference !== 'string' || !draft.reference.trim()) errors.reference = 'Enter an order reference.';
  const date = draft.promisedDate;
  const parsed = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && !date.startsWith('0000') ? new Date(date + 'T00:00:00.000Z') : null;
  if (!parsed || !Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0,10) !== date) errors.promisedDate = 'Choose a valid date.';
  if (sales && !customers.some(row => row.id === draft.customerId)) errors.customerId = 'Select a customer.';
  const seen = new Set();
  if (!draft.items.length) errors.items = 'Add at least one product.';
  draft.items.forEach((row, i) => {
    const prefix = 'items.' + i;
    if (!products.some(item => item.id === row.productId)) errors[prefix + '.productId'] = 'Select a product.';
    else if (seen.has(row.productId)) errors[prefix + '.productId'] = 'Each product can appear once.';
    else seen.add(row.productId);
    const quantity = typeof row.orderedQty === 'number' ? row.orderedQty : /^\d+$/.test(String(row.orderedQty).trim()) ? Number(row.orderedQty) : NaN;
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 2147483647) errors[prefix + '.orderedQty'] = 'Enter a whole number between 1 and 2,147,483,647.';
  });
  return errors;
}
export function prepareOrderAttempt(draft, { sales = false, createKey } = {}) {
  const attempt = prepareCustomerOrder(draft, { createKey });
  if (!sales) return attempt;
  return Object.freeze({ key: attempt.key, body: JSON.stringify({ ...JSON.parse(attempt.body), customerId: draft.customerId }) });
}
export { sendCustomerOrder };
export function prepareConfirmation(orderId, { createKey = () => crypto.randomUUID() } = {}) {
  if (!uuid.test(orderId || '')) throw new TypeError('Invalid order ID.');
  return Object.freeze({ orderId, key: createKey(), body: '{}' });
}
export async function sendConfirmation(attempt, { fetcher, signal } = {}) {
  try {
    const response = await call('/api/orders/' + attempt.orderId + '/confirm', { fetcher, signal, method: 'POST', json: attempt.body, key: attempt.key });
    if (response.status === 401 || response.status === 403) return { kind: failureKind(response.status) };
    if (response.status === 409 || response.status === 404 || response.status === 422) {
      return { kind: 'rejected', code: (await resultJson(response))?.error?.code };
    }
    if (response.status === 200) {
      const order = await resultJson(response);
      if (order?.id === attempt.orderId && order.status === 'confirmed') return { kind: 'confirmed', order };
    }
    return { kind: 'retry' };
  } catch (error) { if (signal?.aborted || error?.name === 'AbortError') throw error; return { kind: 'retry' }; }
}
