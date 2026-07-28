import { desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { FastifyPluginAsync } from 'fastify'
import {
  Cadence,
  SectionKind,
  TEMPLATE_TOKENS,
  TemplateConfig,
  type Template,
} from '@newsletarr/shared'
import { db, schema } from '../db/index.js'
import { unknownTokens } from '../render/template.js'
import { publishIssue, renderIssue, toPreview } from '../services/issue.js'
import { resolvePeriod } from '../services/period.js'
import { syncUpcoming } from '../services/upcoming.js'
import { audit } from '../services/jobs.js'
import { parseJson, parseOr400 } from '../util.js'

const PreviewRequest = z.object({
  cadence: Cadence.default('monthly'),
  anchor: z.number().int().positive().nullish(),
  sections: z.array(SectionKind).min(1).default(['new', 'leaving', 'upcoming']),
})

const SendRequest = PreviewRequest.extend({
  targetId: z.string().min(1),
  /** `update` PATCHes the messages of an already-published issue instead of refusing. */
  mode: z.enum(['create', 'update']).default('create'),
})

const TemplateUpdate = z.object({
  name: z.string().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  config: TemplateConfig.optional(),
})

function toTemplate(row: typeof schema.templates.$inferSelect): Template {
  return {
    id: row.id,
    name: row.name,
    section: row.section as Template['section'],
    enabled: row.enabled,
    config: TemplateConfig.parse(parseJson<unknown>(row.configJson, null)),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/**
 * Tokens the editor referenced that nothing will ever fill in. A typo in a
 * template renders as empty string with no error anywhere — this is the only
 * chance to tell the operator about it.
 */
function templateWarnings(config: TemplateConfig): string[] {
  const checks: Array<[string, string, readonly string[]]> = [
    ['Title', config.titleTemplate, TEMPLATE_TOKENS.header],
    ['Intro', config.introTemplate, TEMPLATE_TOKENS.header],
    ['Footer', config.footerTemplate, TEMPLATE_TOKENS.header],
    ['Overflow', config.overflowTemplate, TEMPLATE_TOKENS.header],
    ['Item', config.itemTemplate, TEMPLATE_TOKENS.item],
  ]
  return checks.flatMap(([label, template, allowed]) => {
    const unknown = unknownTokens(template, allowed)
    return unknown.length ? [`${label}: unknown token(s) ${unknown.map((t) => `{{${t}}}`).join(', ')}`] : []
  })
}

export const newsletterRoutes: FastifyPluginAsync = async (app) => {
  app.get('/api/templates', async () => {
    return db.select().from(schema.templates).all().map(toTemplate)
  })

  app.put<{ Params: { id: string } }>('/api/templates/:id', async (req, reply) => {
    const row = db.select().from(schema.templates).where(eq(schema.templates.id, req.params.id)).get()
    if (!row) return reply.code(404).send({ error: 'Template not found' })

    const input = parseOr400(TemplateUpdate, req.body)

    db.update(schema.templates)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.config !== undefined ? { configJson: JSON.stringify(input.config) } : {}),
        updatedAt: Date.now(),
      })
      .where(eq(schema.templates.id, row.id))
      .run()

    audit({ action: 'template.update', targetKind: 'template', targetId: row.id, actor: 'web' })

    const updated = toTemplate(db.select().from(schema.templates).where(eq(schema.templates.id, row.id)).get()!)
    return { template: updated, warnings: templateWarnings(updated.config) }
  })

  /** What the period resolves to, so the UI can label the window before rendering. */
  app.get('/api/newsletter/period', async (req) => {
    // parseOr400, not .parse: a bad ?cadence= is a client mistake, and a raw
    // ZodError escaping to the error handler would report it as a 500.
    const query = req.query as { cadence?: string; anchor?: string }
    const q = parseOr400(PreviewRequest.pick({ cadence: true, anchor: true }), {
      cadence: query.cadence ?? 'monthly',
      anchor: query.anchor ? Number(query.anchor) : null,
    })
    return resolvePeriod(q.cadence, q.anchor ?? Date.now())
  })

  /** Refreshes `upcoming_items` now instead of waiting for the 05:30 cron. */
  app.post('/api/newsletter/upcoming/sync', async (_req, reply) => {
    try {
      return await syncUpcoming()
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message })
    }
  })

  /**
   * Renders the issue without sending it. Same function publishing calls, so the
   * embeds and the collages here are byte-for-byte what would ship.
   */
  app.post('/api/newsletter/preview', async (req) => {
    return toPreview(await renderIssue(parseOr400(PreviewRequest, req.body ?? {})))
  })

  app.post('/api/newsletter/send', async (req) => {
    const input = parseOr400(SendRequest, req.body)
    const result = await publishIssue({ ...input, actor: req.user?.username ?? 'web' })
    return {
      issueId: result.issueId,
      period: result.period.key,
      periodLabel: result.period.label,
      messageIds: result.messageIds,
      updated: result.updated,
      warnings: result.warnings,
    }
  })

  /** Publish history — "did the newsletter go out, and what was in it?". */
  app.get('/api/issues', async () => {
    const issues = db.select().from(schema.issues).orderBy(desc(schema.issues.createdAt)).limit(50).all()
    const targets = new Map(db.select().from(schema.discordTargets).all().map((t) => [t.id, t.label]))
    const sections = db.select().from(schema.issueSections).all()

    return issues.map((issue) => ({
      id: issue.id,
      period: issue.period,
      cadence: issue.cadence,
      periodStart: issue.periodStart,
      periodEnd: issue.periodEnd,
      state: issue.state,
      targetId: issue.targetId,
      targetLabel: targets.get(issue.targetId) ?? '(deleted target)',
      publishedAt: issue.publishedAt,
      error: issue.error,
      createdAt: issue.createdAt,
      sections: sections
        .filter((s) => s.issueId === issue.id)
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((s) => ({
          section: s.section,
          // A count for display — one unreadable row must not 500 the whole history.
          count: parseJson<string[]>(s.itemIdsJson, []).length + parseJson<string[]>(s.upcomingIdsJson, []).length,
        })),
    }))
  })
}
