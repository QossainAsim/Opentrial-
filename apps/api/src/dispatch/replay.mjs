import { createHash } from 'node:crypto';
import { DispatchError } from './rules.mjs';

export function requestKey(value) {
  if (typeof value !== 'string' || !/^[!-~]{1,128}$/.test(value)) {
    throw new DispatchError(422, 'INVALID_FIELDS', 'Provide a valid Idempotency-Key.');
  }
  return value;
}

// This runs inside the same transaction as the mutation and its audit event.
export async function replayOrRun(client, actor, action, key, input, operation) {
  if (key === undefined) return operation(client);
  const scope = [actor, action, requestKey(key)];
  const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(scope)]);
  const { rows: [stored] } = await client.query(`
    SELECT fingerprint, response FROM idempotency_requests
    WHERE actor_id = $1 AND action = $2 AND request_key = $3`, scope);
  if (stored) {
    if (stored.fingerprint !== fingerprint) {
      throw new DispatchError(409, 'IDEMPOTENCY_KEY_REUSED', 'That request key belongs to a different shipment request.');
    }
    return stored.response;
  }

  const result = JSON.stringify(await operation(client));
  await client.query(`
    INSERT INTO idempotency_requests (actor_id, action, request_key, fingerprint, response)
    VALUES ($1, $2, $3, $4, $5)`, [...scope, fingerprint, result]);
  return JSON.parse(result);
}
