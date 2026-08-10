import { Cron } from 'croner'
import type { FastifyBaseLogger } from 'fastify'
import { env } from '../env.js'
import { syncJellyfinLibrary } from '../services/sync.js'
import { pruneposterCache } from '../render/posterCache.js'
import { recordJobRun } from '../services/jobs.js'
import { pruneExpiredSessions } from '../auth/sessions.js'
import { syncPlayStats } from '../services/playstats.js'
import { scanForCandidates } from '../services/retention.js'
import { executeDueRemovals } from '../services/executor.js'
import { syncUpcoming } from '../services/upcoming.js'
import { publishScheduled } from '../services/issue.js'
import { connectors } from '../connectors/registry.js'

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

    /**
     * Curation, in dependency order and deliberately spread out: statistics at
     * 04:15 (the library sync at 04:00 decides which items exist), candidates at
     * 04:45 once those numbers are fresh, execution at 05:00.
     *
     * Nothing here can delete anything the newsletter has not already announced
     * — the gate lives in the executor's claim statement, not in this schedule —
     * and `DELETE_DRY_RUN` still blocks execution globally.
     */
    new Cron('15 4 * * *', opts, async () => {
      if (!connectors.get('jellystat')) return
      try {
        const summary = await syncPlayStats()
        log.info({ summary }, 'playback statistics synced')
      } catch (err) {
        log.error({ err }, 'playback statistics sync failed')
      }
    }),

    new Cron('45 4 * * *', opts, async () => {
      try {
        const summary = await scanForCandidates()
        if (summary.created > 0) log.info({ summary }, 'retention scan produced new candidates')
        for (const warning of summary.warnings) log.warn({ warning }, 'retention scan warning')
      } catch (err) {
        // A never-synced install throws here by design; not worth an error line.
        log.info({ err: (err as Error).message }, 'retention scan skipped')
      }
    }),

    new Cron('0 5 * * *', opts, async () => {
      try {
        const summary = await executeDueRemovals()
        if (summary.executed > 0 || summary.failed > 0) log.info({ summary }, 'removals executed')
      } catch (err) {
        log.error({ err }, 'removal execution failed')
      }
    }),

    // Upcoming depends on nothing local, so it sits clear of the 04:00–05:00 block.
    new Cron('30 5 * * *', opts, async () => {
      if (!connectors.get('radarr') && !connectors.get('sonarr')) return
      try {
        const summary = await syncUpcoming()
        log.info({ summary }, 'upcoming calendars synced')
        for (const warning of summary.warnings) log.warn({ warning }, 'upcoming sync warning')
      } catch (err) {
        log.error({ err }, 'upcoming calendar sync failed')
      }
    }),

    /**
     * Auto-publish (milestone 4). One hourly tick that reads every target's
     * schedule fresh, rather than a `Cron` per target: targets are created and
     * edited at runtime, so per-target crons would need registration,
     * re-registration on PATCH and disposal on DELETE — a lifecycle to get wrong
     * in exchange for a `getHours()` comparison over a handful of rows.
     *
     * Minute 5 so clock skew cannot land the tick in the previous hour.
     * `publishScheduled` returns null when nothing is due, which is the common
     * case 23 hours a day.
     */
    new Cron('5 * * * *', opts, async () => {
      try {
        const summary = await publishScheduled()
        if (summary) log.info({ summary }, 'scheduled newsletter run finished')
      } catch (err) {
        log.error({ err }, 'scheduled newsletter run failed')
      }
    }),
  ]

  for (const job of jobs) {
    const next = job.nextRun()
    log.info({ pattern: job.getPattern(), next: next?.toISOString() ?? null, tz: env.TZ }, 'cron registered')
  }
  return jobs
}
