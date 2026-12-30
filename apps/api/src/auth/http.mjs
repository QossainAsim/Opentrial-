import { createHash, randomBytes } from 'node:crypto';
import { isBoundedPassword, verifyPassword } from './password.mjs';
export { hashPassword } from './password.mjs';

const routes = new Map([
  ['/api/auth/login', 'POST'], ['/api/auth/me', 'GET'], ['/api/auth/logout', 'POST'],
]);
const roleSet = new Set(['customer', 'sales', 'production', 'dispatch']);
const cookieName = 'ordertrail_session';
const maxLoginBodyBytes = 4096;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const noStore = { 'Cache-Control': 'private, no-store' };
const fail = (status, code, message, headers = {}) => Response.json({ error: { code, message } }, {
  status, headers: { ...noStore, ...headers },
});
const signInRequired = () => fail(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.');
const invalidCredentials = () => fail(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
const digest = value => createHash('sha256').update(value).digest('hex');

function cookieToken(request) {
  const cookies = (request.headers.get('cookie') || '').split(';');
  const values = cookies.map(part => part.trim()).filter(part => part.startsWith(`${cookieName}=`));
  if (values.length !== 1) return null;
  const value = values[0].slice(cookieName.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

function makeCookie(token, maxAge, secure) {
  return `${cookieName}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

function userView(record) {
  if (!record || !uuid.test(record.id || '') || !roleSet.has(record.role) ||
      typeof record.displayName !== 'string' || !record.displayName.trim()) return null;
  if (record.role === 'customer' ? !uuid.test(record.customerId || '') : record.customerId != null) return null;
  return { id: record.id, role: record.role, displayName: record.displayName, customerId: record.customerId ?? null };
}

function safeWriteOrigin(request, configuredOrigin) {
  const supplied = request.headers.get('origin');
  if (supplied !== null && supplied !== (configuredOrigin ?? new URL(request.url).origin)) return false;
  // Non-browser API callers may omit Origin. Browser cross-site requests may not.
  return request.headers.get('sec-fetch-site') !== 'cross-site';
}

async function readLogin(request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return { error: fail(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send a JSON request.') };
  }
  const length = request.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > maxLoginBodyBytes)) {
    return { error: fail(413, 'REQUEST_TOO_LARGE', 'Sign-in request is too large.') };
  }
  if (!request.body) return { error: fail(400, 'INVALID_JSON', 'Send valid JSON.') };
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxLoginBodyBytes) {
        await reader.cancel().catch(() => {});
        return { error: fail(413, 'REQUEST_TOO_LARGE', 'Sign-in request is too large.') };
      }
      chunks.push(Buffer.from(value));
    }
    const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).some(key => key !== 'email' && key !== 'password')) {
      return { error: fail(422, 'INVALID_CREDENTIAL_FIELDS', 'Provide email and password.') };
    }
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email) || !isBoundedPassword(input.password)) {
      return { error: fail(422, 'INVALID_CREDENTIAL_FIELDS', 'Provide email and password.') };
    }
    return { email, password: input.password };
  } catch {
    return { error: fail(400, 'INVALID_JSON', 'Send valid JSON.') };
  } finally { reader.releaseLock(); }
}

/**
 * A process-local login limiter caps expensive key derivation and repetitive
 * attempts against one email. For multi-instance deployments also enforce a
 * rate limit at the trusted reverse proxy (not via untrusted forwarded IPs).
 */
function loginLimiter() {
  const windowMs = 10 * 60 * 1000;
  const maxEntries = 4096;
  const attempts = new Map();
  let running = 0;
  return {
    begin(email) {
      const key = digest(email);
      const now = Date.now();
      const existing = attempts.get(key);
      if (running >= 4 || (existing && existing.until > now && existing.count >= 8)) return null;
      if (!existing || existing.until <= now) {
        if (attempts.size >= maxEntries && !existing) attempts.delete(attempts.keys().next().value);
        attempts.set(key, { count: 1, until: now + windowMs });
      } else existing.count++;
      running++;
      return success => {
        running--;
        if (success) attempts.delete(key);
      };
    },
  };
}

export function createAuth({ pool, appOrigin, secureCookies = true, sessionTtlMs = 8 * 60 * 60 * 1000 }) {
  if (!pool || typeof pool.query !== 'function') throw new TypeError('A PostgreSQL pool is required.');
  const configuredUrl = appOrigin === undefined ? undefined : new URL(appOrigin);
  if (configuredUrl && !['http:', 'https:'].includes(configuredUrl.protocol)) throw new TypeError('appOrigin must be an HTTP(S) origin.');
  if (!Number.isSafeInteger(sessionTtlMs) || sessionTtlMs < 1000 || sessionTtlMs > 31 * 86400000) throw new TypeError('Invalid session lifetime.');
  const configuredOrigin = configuredUrl?.origin;
  const limiter = loginLimiter();

  async function readSession(request) {
    const token = cookieToken(request);
    if (!token) return null;
    const { rows: [record] } = await pool.query(`
      SELECT u.id, u.role, u.display_name AS "displayName", u.customer_id AS "customerId"
      FROM auth_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active = true`, [digest(token)]);
    return userView(record);
  }

  async function handle(request) {
    const path = new URL(request.url).pathname;
    if (!routes.has(path)) return null;
    const method = routes.get(path);
    if (request.method !== method) return fail(405, 'METHOD_NOT_ALLOWED', 'This method is not available.', { Allow: method });
    if (method === 'POST' && !safeWriteOrigin(request, configuredOrigin)) return fail(403, 'FORBIDDEN', 'Submit requests from the application.');
    if (path === '/api/auth/me') {
      const user = await readSession(request);
      return user ? Response.json({ user }, { headers: noStore }) : signInRequired();
    }
    if (path === '/api/auth/logout') {
      const token = cookieToken(request);
      if (token) await pool.query('DELETE FROM auth_sessions WHERE token_hash = $1', [digest(token)]);
      return new Response(null, { status: 204, headers: { ...noStore, 'Set-Cookie': makeCookie('', 0, secureCookies) } });
    }

    const input = await readLogin(request);
    if (input.error) return input.error;
    const finish = limiter.begin(input.email);
    if (!finish) return fail(429, 'TRY_LATER', 'Too many sign-in attempts. Try again later.', { 'Retry-After': '600' });
    let success = false;
    try {
      const { rows: [record] } = await pool.query(`
        SELECT id, role, display_name AS "displayName", customer_id AS "customerId", password_hash AS "passwordHash", active
        FROM users WHERE email = $1`, [input.email]);
      const passwordOk = await verifyPassword(input.password, record?.passwordHash);
      const user = userView(record);
      if (!passwordOk || record?.active !== true || !user) return invalidCredentials();
      const token = randomBytes(32).toString('base64url');
      const previous = cookieToken(request);
      // Remove the previous token and create a new one atomically to rotate on login.
      await pool.query(`
        WITH revoked AS (DELETE FROM auth_sessions WHERE token_hash = $4)
        INSERT INTO auth_sessions (token_hash, user_id, expires_at)
        VALUES ($1, $2, now() + ($3::bigint * interval '1 millisecond'))`,
      [digest(token), user.id, sessionTtlMs, previous ? digest(previous) : null]);
      success = true;
      return Response.json({ user }, { headers: {
        ...noStore, 'Set-Cookie': makeCookie(token, Math.floor(sessionTtlMs / 1000), secureCookies),
      } });
    } finally { finish(success); }
  }
  return { readSession, handle };
}
