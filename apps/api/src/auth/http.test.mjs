import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createAuth, hashPassword } from './http.mjs';
import { verifyPassword } from './password.mjs';

const origin = 'https://ordertrail.test';
const password = 'not-a-real-demo-password';
const buyerId = '00000000-0000-4000-8000-000000000002';
const accountId = '00000000-0000-4000-8000-000000000001';
const expected = { id: accountId, role: 'customer', displayName: 'Test customer', customerId: buyerId };
const passwordHash = await hashPassword(password);
const account = { ...expected, active: true, passwordHash };
const sha = value => createHash('sha256').update(value).digest('hex');

function memoryPool() {
  const sessions = new Map();
  let user = { ...account };
  return {
    sessions,
    setUser: value => { user = { ...user, ...value }; },
    async query(sql, parameters) {
      if (sql.includes('FROM users WHERE email')) return { rows: parameters[0] === 'buyer@example.test' ? [user] : [] };
      if (sql.includes('FROM auth_sessions s JOIN users u')) {
        const session = sessions.get(parameters[0]);
        return { rows: session?.userId === user.id && session.expiresAt > Date.now() && user.active ? [user] : [] };
      }
      if (sql.includes('INSERT INTO auth_sessions')) {
        const [key, userId, ttl, oldKey] = parameters;
        if (oldKey) sessions.delete(oldKey);
        sessions.set(key, { userId, expiresAt: Date.now() + ttl });
        return { rows: [] };
      }
      if (sql.includes('DELETE FROM auth_sessions')) {
        sessions.delete(parameters[0]);
        return { rows: [] };
      }
      assert.fail(`Unexpected SQL: ${sql}`);
    },
  };
}
function request(path, { cookie, body, method = body === undefined ? 'GET' : 'POST', source = origin, extraHeaders = {} } = {}) {
  const headers = new Headers(extraHeaders);
  if (method === 'POST' && source !== false) headers.set('Origin', source);
  if (cookie) headers.set('Cookie', cookie);
  if (body !== undefined && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  return new Request(origin + path, { method, headers, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) });
}
const login = (auth, data = {}) => auth.handle(request('/api/auth/login', { body: { email: ' Buyer@Example.Test ', password, ...data } }));
const firstCookie = response => response.headers.get('set-cookie').split(';')[0];

test('scrypt salts are random, known password verifies, dummy and wrong hashes fail', async () => {
  assert.notEqual(await hashPassword(password), passwordHash);
  assert.equal(await verifyPassword(password, passwordHash), true);
  assert.equal(await verifyPassword('wrong', passwordHash), false);
  assert.equal(await verifyPassword(password, null), false);
  assert.equal(await verifyPassword(password, 'corrupt'), false);
  await assert.rejects(hashPassword('too short'), TypeError);
});

test('login returns only verified identity and stores a SHA-256 token digest', async () => {
  const pool = memoryPool(); const auth = createAuth({ pool, appOrigin: origin });
  const response = await login(auth);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { user: expected });
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, /^ordertrail_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=28800; HttpOnly; SameSite=Strict; Secure$/);
  const rawToken = firstCookie(response).split('=')[1];
  assert.equal(pool.sessions.has(rawToken), false);
  assert.equal(pool.sessions.has(sha(rawToken)), true);
  const me = request('/api/auth/me', { cookie: firstCookie(response) });
  assert.deepEqual(await auth.readSession(me), expected);
  const found = await auth.handle(me);
  assert.equal(found.status, 200);
  assert.deepEqual(await found.json(), { user: expected });
});

test('wrong, unknown and disabled credentials return the same response', async () => {
  const pool = memoryPool(); const auth = createAuth({ pool, appOrigin: origin });
  const wrong = await login(auth, { password: 'incorrect' });
  const unknown = await login(auth, { email: 'unknown@example.test' });
  pool.setUser({ active: false });
  const inactive = await login(auth);
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.equal(inactive.status, 401);
  assert.deepEqual(await wrong.json(), await unknown.json());
  assert.equal(inactive.headers.has('set-cookie'), false);
  assert.equal(pool.sessions.size, 0);
});

test('role and identity are taken from the server, never user-supplied login fields or fake cookie', async () => {
  const pool = memoryPool(); const auth = createAuth({ pool, appOrigin: origin });
  assert.equal((await login(auth, { role: 'sales' })).status, 422);
  assert.equal(await auth.readSession(request('/api/auth/me', { cookie: 'role=sales; ordertrail_session=' + 'z'.repeat(43) })), null);
  pool.setUser({ role: 'sales', customerId: null });
  const response = await login(auth);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).user, { ...expected, role: 'sales', customerId: null });
});

test('login rotation, duplicate cookies, expiry, disabled accounts and logout revoke access', async () => {
  const pool = memoryPool(); const auth = createAuth({ pool, appOrigin: origin, sessionTtlMs: 60_000, secureCookies: false });
  const first = firstCookie(await login(auth));
  const duplicate = first + '; ' + first;
  assert.equal(await auth.readSession(request('/api/auth/me', { cookie: duplicate })), null);
  const secondResponse = await auth.handle(request('/api/auth/login', { cookie: first, body: { email: 'buyer@example.test', password } }));
  const second = firstCookie(secondResponse);
  assert.notEqual(second, first);
  assert.equal(secondResponse.headers.get('set-cookie').includes('; Secure'), false);
  assert.equal(await auth.readSession(request('/api/auth/me', { cookie: first })), null);
  assert.deepEqual(await auth.readSession(request('/api/auth/me', { cookie: second })), expected);
  pool.setUser({ active: false });
  assert.equal(await auth.readSession(request('/api/auth/me', { cookie: second })), null);
  pool.setUser({ active: true });
  const row = [...pool.sessions.values()][0];
  row.expiresAt = Date.now() - 1;
  assert.equal((await auth.handle(request('/api/auth/me', { cookie: second }))).status, 401);
  row.expiresAt = Date.now() + 10000;
  const logout = await auth.handle(request('/api/auth/logout', { method: 'POST', cookie: second }));
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0; HttpOnly; SameSite=Strict/);
  assert.equal(await auth.readSession(request('/api/auth/me', { cookie: second })), null);
});

test('method, origin, payload and length guards reject invalid writes', async () => {
  const auth = createAuth({ pool: memoryPool(), appOrigin: origin });
  assert.equal(await auth.handle(request('/api/orders')), null);
  const wrongMethod = await auth.handle(request('/api/auth/login'));
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST');
  assert.equal((await auth.handle(request('/api/auth/login', { source: 'https://attacker.test', body: { email: 'buyer@example.test', password } }))).status, 403);
  assert.equal((await auth.handle(request('/api/auth/logout', { source: false, method: 'POST', extraHeaders: { 'Sec-Fetch-Site': 'cross-site' } }))).status, 403);
  assert.equal((await auth.handle(request('/api/auth/login', { body: 'not json', extraHeaders: { 'Content-Type': 'text/plain' } }))).status, 415);
  assert.equal((await auth.handle(request('/api/auth/login', { body: 'not json' }))).status, 400);
  assert.equal((await auth.handle(request('/api/auth/login', { body: 'x'.repeat(5000) }))).status, 413);
  assert.equal((await login(auth, { email: 'broken' })).status, 422);
});

test('throttle repeated sign-in failures before running another password check', async () => {
  const pool = memoryPool(); const auth = createAuth({ pool, appOrigin: origin });
  for (let i = 0; i < 8; i++) assert.equal((await login(auth, { password: 'bad' })).status, 401);
  const denied = await login(auth);
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('retry-after'), '600');
});
