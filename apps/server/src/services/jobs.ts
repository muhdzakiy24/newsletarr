import { randomUUID } from 'node:crypto'
import { desc, eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { redact } from '../crypto/secrets.js'

/**
 * Wraps a background job so every run leaves a row behind — the UI's "last sync"
 * and "last publish" readouts come from here, and so does the answer to
 * "why didn't the newsletter go out last night?".
 */
export async function recordJobRun<T>(job: string, fn: () => Promise<T>): Promise<T> {
  const id = randomUUID()
  db.insert(schema.jobRuns).values({ id, job, startedAt: Date.now() }).run()
  try {
    const result = await fn()
    db.update(schema.jobRuns)
      .set({ finishedAt: Date.now(), ok: true, detailJson: safeJson(result) })
      .where(eq(schema.jobRuns.id, id))
      .run()
    return result
  } catch (err) {
    const message = err instanceof Error ? redact(err.message) : String(err)
    db.update(schema.jobRuns)
      .set({ finishedAt: Date.now(), ok: false, error: message })
      .where(eq(schema.jobRuns.id, id))
      .run()
    throw err
  }
}

function safeJson(value: unknown): string | null {
  try {
    const s = JSON.stringify(value)
    return s ? redact(s).slice(0, 8000) : null
  } catch {
    return null
  }
}

export function recentJobRuns(limit = 25) {
  return db.select().from(schema.jobRuns).orderBy(desc(schema.jobRuns.startedAt)).limit(limit).all()
}

export function lastJobRun(job: string) {
  return db
    .select()
    .from(schema.jobRuns)
    .where(eq(schema.jobRuns.job, job))
    .orderBy(desc(schema.jobRuns.startedAt))
    .limit(1)
    .get()
}

export interface AuditEntry {
  actor?: string
  action: string
  targetKind?: string
  targetId?: string
  dryRun?: boolean
  detail?: unknown
}

/**
 * Append-only record of consequential actions — every delete, every publish.
 * Deliberately separate from job_runs: this is the trail you read when something
 * went missing from the library.
 */
export function audit(entry: AuditEntry): void {
  db.insert(schema.auditLog)
    .values({
      id: randomUUID(),
      at: Date.now(),
      actor: entry.actor ?? 'system',
      action: entry.action,
      targetKind: entry.targetKind ?? null,
      targetId: entry.targetId ?? null,
      dryRun: entry.dryRun ?? false,
      detailJson: safeJson(entry.detail),
    })
    .run()
}

export function recentAudit(limit = 100) {
  return db.select().from(schema.auditLog).orderBy(desc(schema.auditLog.at)).limit(limit).all()
}
