import pg from 'pg';
import { createAuth } from '../auth/index.mjs';
import { createPostgresOrderRepository, appendOrderEvent } from '../orders/postgres-repository.mjs';

export function parseAppOrigin(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.href !== `${url.origin}/`) throw new Error('APP_ORIGIN must be an HTTP(S) origin, without a path.');
  return url;
}

// A fresh login is verified against PostgreSQL; only the session cookie supplies identity.
export async function createRuntime({ pool, connectionString = process.env.DATABASE_URL,
  appOrigin = process.env.APP_ORIGIN, allowLocalHttp = process.env.ORDERTRAIL_LOCAL_HTTP === '1' } = {}) {
  const origin = parseAppOrigin(appOrigin);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname);
  if (origin.protocol !== 'https:' && (!allowLocalHttp || !loopback)) throw new Error('Use HTTPS or explicitly enable loopback-only local HTTP.');
  if (!pool && !connectionString) throw new Error('Set DATABASE_URL.');
  const db = pool ?? new pg.Pool({ connectionString, connectionTimeoutMillis: 3_000 });
  const orderRepository = createPostgresOrderRepository(db);
  const auth = createAuth({ pool: db, appOrigin: origin.origin, secureCookies: origin.protocol === 'https:' });
  return { pool: db, orderRepository, appendOrderEvent, readSession: auth.readSession,
    handleAuth: auth.handle, appOrigin: origin.origin, close: async () => { if (!pool) await db.end(); } };
}
