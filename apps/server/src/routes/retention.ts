import { and, desc, eq, lte } from 'drizzle-orm'
import type { FastifyPluginAsync } from 'fastify'
import {
  ApproveRemovalInput,
  CreateRemovalInput,
  RemovalQuery,
  RetentionRuleInput,
  SnoozeRemovalInput,
} from '@newsletarr/shared'
import { db, schema } from '../db/index.js'
import { parseOr400 } from '../util.js'
import { listRules, nominateRemoval, scanForCandidates, upsertRule } from '../services/retention.js'
import {
  approveRemoval,
  capabilities,
  executeDueRemovals,
  executionPlan,
  retryRemoval,
  spareRemoval,
} from '../services/executor.js'
import { syncPlayStats } from '../services/playstats.js'
import { audit } from '../services/jobs.js'

/** The queue row the UI renders: the removal plus enough of the item to read it. */
function withItem(row: { removal: typeof schema.removals.$inferSelect; item: typeof schema.mediaItems.$inferSelect | null }) {
  return {
    ...row.removal,
    title: row.item?.title ?? '(no longer in the library cache)',
    kind: row.item?.kind ?? null,
    year: row.item?.year ?? null,
    sizeBytes: row.item?.sizeBytes ?? null,
    libraryName: row.item?.libraryName ?? null,
  }
}

export const retentionRoutes: FastifyPluginAsync = async (app) => {
  app.get('/api/retention/rules', async () => listRules())

  app.post('/api/retention/rules', async (req, reply) =>
    reply.code(201).send(upsertRule(parseOr400(RetentionRuleInput, req.body))),
  )

  app.put<{ Params: { id: string } }>('/api/retention/rules/:id', async (req, reply) => {
    const existing = db.select().from(schema.retentionRules).where(eq(schema.retentionRules.id, req.params.id)).get()
    if (!existing) return reply.code(404).send({ error: 'Rule not found' })
    return upsertRule(parseOr400(RetentionRuleInput, req.body), req.params.id)
  })

  app.delete<{ Params: { id: string } }>('/api/retention/rules/:id', async (req, reply) => {
    const existing = db.select().from(schema.retentionRules).where(eq(schema.retentionRules.id, req.params.id)).get()
    if (!existing) return reply.code(404).send({ error: 'Rule not found' })
    db.delete(schema.retentionRules).where(eq(schema.retentionRules.id, req.params.id)).run()
    audit({ action: 'retention.rule.delete', targetKind: 'retention_rule', targetId: req.params.id, actor: req.user?.username ?? 'web' })
    return reply.code(204).send()
  })

  /** The curation queue. */
  app.get('/api/removals', async (req) => {
    const q = parseOr400(RemovalQuery, req.query)
    const filters = []
    if (q.state) filters.push(eq(schema.removals.state, q.state))
    if (q.dueBefore) filters.push(lte(schema.removals.removeAfter, q.dueBefore))

    const rows = db
      .select({ removal: schema.removals, item: schema.mediaItems })
      .from(schema.removals)
      .leftJoin(schema.mediaItems, eq(schema.mediaItems.id, schema.removals.mediaItemId))
      .where(filters.length ? and(...filters) : undefined)
      .orderBy(desc(schema.removals.updatedAt))
      .limit(q.limit)
      .offset(q.offset)
      .all()

    return { items: rows.map(withItem), limit: q.limit, offset: q.offset }
  })

  /** Hand-pick an item into the queue. Joins the same pipeline a scan feeds. */
  app.post('/api/removals', async (req, reply) =>
    reply.code(201).send(nominateRemoval(parseOr400(CreateRemovalInput, req.body), req.user?.username ?? 'web')),
  )

  /** Pull playback history from Jellystat — the input to every rule. */
  app.post('/api/retention/sync-stats', async (req, reply) => {
    try {
      return await syncPlayStats()
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message })
    }
  })

  app.post('/api/retention/scan', async (req) =>
    scanForCandidates(Date.now(), req.user?.username ?? 'web'),
  )

  app.post<{ Params: { id: string } }>('/api/removals/:id/approve', async (req) =>
    approveRemoval(req.params.id, parseOr400(ApproveRemovalInput, req.body ?? {}), req.user?.username ?? 'web'),
  )

  app.post<{ Params: { id: string } }>('/api/removals/:id/spare', async (req) =>
    spareRemoval(req.params.id, parseOr400(SnoozeRemovalInput, req.body ?? {}), req.user?.username ?? 'web'),
  )

  app.post<{ Params: { id: string } }>('/api/removals/:id/retry', async (req) =>
    retryRemoval(req.params.id, req.user?.username ?? 'web'),
  )

  /** Read-only: what would be deleted, and what is holding each one back. */
  app.get('/api/retention/plan', async () => ({
    dryRun: capabilities().dryRun,
    entries: executionPlan(),
  }))

  /**
   * Runs the executor. Still fully gated — this cannot delete anything that the
   * newsletter has not announced with the promised notice period elapsed, and
   * it does nothing at all while DELETE_DRY_RUN is on.
   */
  app.post('/api/retention/execute', async (req) => {
    const body = (req.body ?? {}) as { ids?: string[] }
    return executeDueRemovals({
      actor: req.user?.username ?? 'web',
      ...(Array.isArray(body.ids) && body.ids.length ? { ids: body.ids } : {}),
    })
  })
}
