import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const N = 32768;
const r = 8;
const p = 3;
const maxmem = 128 * 1024 * 1024;
const LIMIT = 2;
let active = 0;

export class AuthBusyError extends Error {
  constructor() { super('Authentication capacity exhausted'); this.name = 'AuthBusyError'; }
}

async function derive(password: string, salt: Buffer): Promise<Buffer> {
  if (active >= LIMIT) throw new AuthBusyError();
  active++;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 32, { N, r, p, maxmem }, (err, key) => err ? reject(err) : resolve(key));
    });
  } finally { active--; }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, hash: string | null): Promise<boolean> {
  const parts = hash?.split('$');
  const saltHex = parts?.[1] ?? '';
  const keyHex = parts?.[2] ?? '';
  const valid = parts?.length === 3 && parts[0] === 'scrypt' && /^[0-9a-f]{32}$/.test(saltHex) && /^[0-9a-f]{64}$/.test(keyHex);
  const salt = valid ? Buffer.from(saltHex, 'hex') : Buffer.alloc(16);
  const expected = valid ? Buffer.from(keyHex, 'hex') : Buffer.alloc(32);
  const actual = await derive(password, salt);
  return timingSafeEqual(actual, expected) && !!valid;
}
