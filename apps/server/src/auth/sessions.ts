import { createHash, randomBytes } from 'node:crypto'
import { and, eq, lt } from 'drizzle-orm'
import type { SessionUser } from '@newsletarr/shared'
import { db, schema } from '../db/index.js'

export const SESSION_COOKIE = 'newsletarr_session'

const TTL_MS = 30 * 86_400_000
/** Only rewrite `expires_at` when it has drifted by a day, to keep logins cheap. */
const SLIDE_AFTER_MS = 86_400_000

const hash = (token: string) => createHash('sha256').update(token).digest('hex')

export interface SessionMeta {
  userAgent?: string | undefined
  ip?: string | undefined
}

/** Returns the raw token — the only moment it exists outside the client's cookie. */
export function createSession(userId: string, meta: SessionMeta = {}): { token: string; expiresAt: number } {
  const token = randomBytes(32).toString('base64url')
  const now = Date.now()
  const expiresAt = now + TTL_MS
  db.insert(schema.sessions)
    .values({
      tokenHash: hash(token),
      userId,
      createdAt: now,
      expiresAt,
      lastSeenAt: now,
      userAgent: meta.userAgent?.slice(0, 256) ?? null,
      ip: meta.ip ?? null,
    })
    .run()
  return { token, expiresAt }
}

/**
 * Resolves a cookie token to its user, sliding the expiry forward. Expired rows
 * are deleted on sight rather than waiting for the sweeper.
 */
export function resolveSession(token: string | undefined): SessionUser | null {
  if (!token) return null
  const tokenHash = hash(token)
  const row = db.select().from(schema.sessions).where(eq(schema.sessions.tokenHash, tokenHash)).get()
  if (!row) return null

  const now = Date.now()
  if (row.expiresAt <= now) {
    db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, tokenHash)).run()
    return null
  }

  const user = db.select().from(schema.users).where(eq(schema.users.id, row.userId)).get()
  if (!user) {
    db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, tokenHash)).run()
    return null
  }

  const nextExpiry = now + TTL_MS
  if (nextExpiry - row.expiresAt > SLIDE_AFTER_MS) {
    db.update(schema.sessions)
      .set({ lastSeenAt: now, expiresAt: nextExpiry })
      .where(eq(schema.sessions.tokenHash, tokenHash))
      .run()
  } else {
    db.update(schema.sessions).set({ lastSeenAt: now }).where(eq(schema.sessions.tokenHash, tokenHash)).run()
  }

  return {
    id: user.id,
    username: user.username,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
  }
}

export function destroySession(token: string | undefined): void {
  if (!token) return
  db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, hash(token))).run()
}

/** Used after a password change: every other device must log in again. */
export function destroyOtherSessions(userId: string, keepToken: string | undefined): number {
  const keep = keepToken ? hash(keepToken) : null
  const rows = db.select().from(schema.sessions).where(eq(schema.sessions.userId, userId)).all()
  let removed = 0
  for (const row of rows) {
    if (keep && row.tokenHash === keep) continue
    db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, row.tokenHash)).run()
    removed++
  }
  return removed
}

export function pruneExpiredSessions(now = Date.now()): number {
  const stale = db
    .select({ tokenHash: schema.sessions.tokenHash })
    .from(schema.sessions)
    .where(lt(schema.sessions.expiresAt, now))
    .all()
  for (const row of stale) {
    db.delete(schema.sessions)
      .where(and(eq(schema.sessions.tokenHash, row.tokenHash), lt(schema.sessions.expiresAt, now)))
      .run()
  }
  return stale.length
}
