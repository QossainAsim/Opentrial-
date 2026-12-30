import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const options = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const keySize = 32;
const saltSize = 16;
const encoded = /^scrypt-v1\$([0-9a-f]{32})\$([0-9a-f]{64})$/;
const passwordMaxBytes = 1024;
const dummySalt = Buffer.alloc(saltSize);
const dummyKey = Buffer.alloc(keySize);

export function isBoundedPassword(value) {
  return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value, 'utf8') <= passwordMaxBytes;
}

// Operator provisioning calls this with a secret supplied outside the source tree.
// Use at least twelve characters; deployers should prefer a generated secret.
export async function hashPassword(password) {
  if (!isBoundedPassword(password) || password.length < 12) {
    throw new TypeError('Password must be at least 12 characters and no more than 1024 UTF-8 bytes.');
  }
  const salt = randomBytes(saltSize);
  const key = await scrypt(password, salt, keySize, options);
  return `scrypt-v1$${salt.toString('hex')}$${key.toString('hex')}`;
}

// A missing or malformed record still derives a key so unknown accounts and
// incorrect passwords follow comparable work. No plaintext password is stored.
export async function verifyPassword(password, passwordHash) {
  if (!isBoundedPassword(password)) return false;
  const parsed = typeof passwordHash === 'string' ? encoded.exec(passwordHash) : null;
  const salt = parsed ? Buffer.from(parsed[1], 'hex') : dummySalt;
  const expected = parsed ? Buffer.from(parsed[2], 'hex') : dummyKey;
  const actual = await scrypt(password, salt, keySize, options);
  return timingSafeEqual(actual, expected) && Boolean(parsed);
}
