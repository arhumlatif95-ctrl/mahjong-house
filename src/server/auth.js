import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);

export const USERNAME_RE = /^[A-Za-z0-9_]{3,16}$/;
export const SESSION_TTL = 30 * 24 * 3600 * 1000;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  const [, saltHex, keyHex] = String(stored).split('$');
  if (!saltHex || !keyHex) return false;
  const key = await scrypt(password, Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(keyHex, 'hex');
  return expected.length === key.length && timingSafeEqual(expected, key);
}

export const newToken = () => randomBytes(32).toString('hex');

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function sessionCookie(token, secure, maxAgeMs = SESSION_TTL) {
  return [
    `sid=${token}`,
    'Path=/',
    'HttpOnly',
    // Over HTTPS the game may sit inside the store's page, which makes this a
    // cross-site cookie: SameSite=None + Partitioned lets browsers keep it there.
    secure ? 'SameSite=None' : 'SameSite=Lax',
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
    secure ? 'Secure' : '',
    secure ? 'Partitioned' : '',
  ].filter(Boolean).join('; ');
}

/** Tiny fixed-window rate limiter keyed by IP. */
export function rateLimiter(limit, windowMs) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const h = hits.get(key);
    if (!h || now - h.start > windowMs) {
      hits.set(key, { start: now, n: 1 });
      return true;
    }
    h.n++;
    return h.n <= limit;
  };
}
