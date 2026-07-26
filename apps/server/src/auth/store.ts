import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { hashPassword } from './passwords.js'

const SETUP_COMPLETE_KEY = 'setup.complete'

export function adminExists(): boolean {
  return Boolean(db.select({ id: schema.users.id }).from(schema.users).get())
}

export function getAdmin() {
  return db.select().from(schema.users).get() ?? null
}

/**
 * Creates the single admin. The caller must have already established that none
 * exists; the UNIQUE constraint on `singleton` is the real guard, so a race
 * between two concurrent setup requests fails at the database rather than
 * silently producing a second account.
 */
export async function createAdmin(username: string, password: string) {
  const now = Date.now()
  const id = randomUUID()
  db.insert(schema.users)
    .values({
      id,
      singleton: 1,
      username,
      passwordHash: await hashPassword(password),
      createdAt: now,
      updatedAt: now,
      lastLoginAt: null,
    })
    .run()
  return db.select().from(schema.users).where(eq(schema.users.id, id)).get()!
}

export async function setPassword(userId: string, password: string): Promise<void> {
  db.update(schema.users)
    .set({ passwordHash: await hashPassword(password), updatedAt: Date.now() })
    .where(eq(schema.users.id, userId))
    .run()
}

export function recordLogin(userId: string): void {
  db.update(schema.users).set({ lastLoginAt: Date.now() }).where(eq(schema.users.id, userId)).run()
}

export function getSetting(key: string): string | null {
  return db.select().from(schema.appSettings).where(eq(schema.appSettings.key, key)).get()?.value ?? null
}

export function setSetting(key: string, value: string): void {
  const now = Date.now()
  const existing = db.select().from(schema.appSettings).where(eq(schema.appSettings.key, key)).get()
  if (existing) {
    db.update(schema.appSettings).set({ value, updatedAt: now }).where(eq(schema.appSettings.key, key)).run()
  } else {
    db.insert(schema.appSettings).values({ key, value, updatedAt: now }).run()
  }
}

export const isSetupComplete = () => getSetting(SETUP_COMPLETE_KEY) === 'true'
export const markSetupComplete = () => setSetting(SETUP_COMPLETE_KEY, 'true')

/**
 * Login throttle. In-process and per-IP: a self-hosted single-admin app does not
 * need shared state, and the goal is only to make online password guessing
 * uneconomic. Successful logins clear the counter.
 */
const FAILURE_WINDOW_MS = 15 * 60_000
const FREE_ATTEMPTS = 5
const MAX_DELAY_MS = 5 * 60_000

const failures = new Map<string, { count: number; firstAt: number; blockedUntil: number }>()

export function throttleCheck(key: string, now = Date.now()): { blocked: true; retryAfterSec: number } | { blocked: false } {
  const entry = failures.get(key)
  if (!entry) return { blocked: false }
  if (now - entry.firstAt > FAILURE_WINDOW_MS && now >= entry.blockedUntil) {
    failures.delete(key)
    return { blocked: false }
  }
  if (now < entry.blockedUntil) {
    return { blocked: true, retryAfterSec: Math.ceil((entry.blockedUntil - now) / 1000) }
  }
  return { blocked: false }
}

export function throttleFail(key: string, now = Date.now()): void {
  const entry = failures.get(key) ?? { count: 0, firstAt: now, blockedUntil: 0 }
  entry.count += 1
  if (entry.count > FREE_ATTEMPTS) {
    const over = entry.count - FREE_ATTEMPTS
    entry.blockedUntil = now + Math.min(2 ** over * 1000, MAX_DELAY_MS)
  }
  failures.set(key, entry)
}

export function throttleReset(key: string): void {
  failures.delete(key)
}
