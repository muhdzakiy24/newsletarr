import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

/**
 * Password hashing on Node's built-in scrypt rather than argon2 or bcrypt.
 *
 * Both of those are native addons, and this project already carries two
 * (`better-sqlite3`, `sharp`) whose prebuilds break on every Node major upgrade.
 * A third one guarding *login* would mean a Node bump locks you out of your own
 * app. scrypt is memory-hard, in core, and needs no rebuild.
 *
 * Stored format: `scrypt$N$r$p$salt$hash`, all base64url. The parameters travel
 * with the hash so they can be raised later without invalidating old passwords.
 */
const scrypt = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>

const N = 2 ** 15 // ~32 MB of memory per hash
const R = 8
const P = 1
const KEYLEN = 32
const SALT_BYTES = 16
// scrypt requires maxmem >= 128 * N * r (≈33.5 MB here); leave headroom.
const MAXMEM = 96 * 1024 * 1024

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES)
  const key = await scrypt(password, salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM })
  return ['scrypt', N, R, P, salt.toString('base64url'), key.toString('base64url')].join('$')
}

/**
 * Constant-time comparison against a stored hash. Returns false rather than
 * throwing on a malformed record, so a corrupt row denies access instead of
 * crashing the login route.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false

  const n = Number(parts[1])
  const r = Number(parts[2])
  const p = Number(parts[3])
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return false

  let salt: Buffer
  let expected: Buffer
  try {
    salt = Buffer.from(parts[4] as string, 'base64url')
    expected = Buffer.from(parts[5] as string, 'base64url')
  } catch {
    return false
  }
  if (salt.length === 0 || expected.length === 0) return false

  try {
    const key = await scrypt(password, salt, expected.length, {
      N: n,
      r,
      p,
      maxmem: Math.max(MAXMEM, 128 * n * r * 2),
    })
    return key.length === expected.length && timingSafeEqual(key, expected)
  } catch {
    return false
  }
}
