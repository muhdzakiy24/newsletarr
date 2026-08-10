import { createRequire } from 'node:module'
import type { FastifyPluginAsync } from 'fastify'
import { ConnectionKind, REQUIRED_CONNECTIONS, type HealthReport } from '@newsletarr/shared'
import { db, schema } from '../db/index.js'
import { env } from '../env.js'
import { recentAudit, recentJobRuns } from '../services/jobs.js'

const startedAt = Date.now()

// Read the version rather than repeat it: `src/routes/` and `dist/routes/` sit
// at the same depth, so one path works in dev and in the image. A release then
// touches package.json only, instead of leaving a stale literal here reporting
// a version the release notes disagree with.
const { version } = createRequire(import.meta.url)('../../package.json') as { version: string }

export const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get('/api/health', async (req) => {
    // This route is public so the container HEALTHCHECK can reach it without
    // credentials, which means an anonymous caller must not learn the shape of
    // the install. Liveness only until signed in.
    if (!req.user) {
      return {
        ok: true,
        version,
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      }
    }

    const rows = db.select().from(schema.connections).all()
    const byKind = new Map(rows.map((r) => [r.kind, r]))

    const connections = ConnectionKind.options.map((kind) => {
      const row = byKind.get(kind)
      return {
        kind,
        configured: Boolean(row),
        enabled: row?.enabled ?? false,
        ok: row?.lastCheckOk ?? null,
        required: REQUIRED_CONNECTIONS.includes(kind),
      }
    })

    const report: HealthReport = {
      // Healthy means every *required* connection is configured, enabled and
      // last checked out fine. Optional connectors being absent is not a fault.
      ok: connections.filter((c) => c.required).every((c) => c.configured && c.enabled && c.ok !== false),
      version,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      timezone: env.TZ,
      deleteDryRun: env.DELETE_DRY_RUN,
      connections,
    }
    return report
  })

  app.get('/api/jobs', async () => recentJobRuns(30))
  app.get('/api/audit', async () => recentAudit(100))
}
