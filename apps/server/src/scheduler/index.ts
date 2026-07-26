import { Cron } from 'croner'
import type { FastifyBaseLogger } from 'fastify'
import { env } from '../env.js'
import { syncJellyfinLibrary } from '../services/sync.js'
import { pruneposterCache } from '../render/posterCache.js'
import { recordJobRun } from '../services/jobs.js'
import { pruneExpiredSessions } from '../auth/sessions.js'

/**
 * In-process cron. A self-hosted single-user app does not justify Redis and a
 * separate worker; croner honours the configured TZ, which matters because every
 * "this month" boundary is local-time.
 *
 * `protect: true` skips a run that would overlap the previous one — a long sync
 * must not stack up behind itself.
 */
export function startScheduler(log: FastifyBaseLogger): Cron[] {
  const opts = { timezone: env.TZ, protect: true } as const

  const jobs: Cron[] = [
    new Cron('0 4 * * *', opts, async () => {
      log.info('scheduled library sync starting')
      try {
        const summary = await syncJellyfinLibrary()
        log.info({ summary }, 'scheduled library sync finished')
      } catch (err) {
        log.error({ err }, 'scheduled library sync failed')
      }
    }),

    new Cron('30 4 * * 0', opts, async () => {
      try {
        const removed = await recordJobRun('maintenance:prune-posters', async () => pruneposterCache(60))
        log.info({ removed }, 'poster cache pruned')
      } catch (err) {
        log.error({ err }, 'poster cache prune failed')
      }
    }),

    // Expired sessions are also deleted lazily on lookup; this only clears rows
    // belonging to clients that never came back.
    new Cron('45 4 * * *', opts, () => {
      const removed = pruneExpiredSessions()
      if (removed > 0) log.info({ removed }, 'expired sessions pruned')
    }),

    // Milestone 4/5 hook points, registered now so the cadence is visible in one
    // place: assemble+publish the monthly issue, and execute due removals.
    //   new Cron('0 9 1 * *', opts, publishMonthlyIssue)
    //   new Cron('0 5 * * *', opts, executeDueRemovals)
  ]

  for (const job of jobs) {
    const next = job.nextRun()
    log.info({ pattern: job.getPattern(), next: next?.toISOString() ?? null, tz: env.TZ }, 'cron registered')
  }
  return jobs
}
