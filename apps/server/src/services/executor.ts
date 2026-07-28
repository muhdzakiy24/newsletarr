import { and, asc, eq, inArray, isNotNull, lte, sql } from 'drizzle-orm'
import {
  EXECUTABLE_FROM,
  type ApproveRemovalInput,
  type ExecutionBlock,
  type ExecutionPlanEntry,
  type SnoozeRemovalInput,
} from '@newsletarr/shared'
import { db, schema } from '../db/index.js'
import { env } from '../env.js'
import { connectors } from '../connectors/registry.js'
import { audit, recordJobRun } from './jobs.js'

/**
 * The delete path. Everything here exists to make one sentence true: *nothing
 * is deleted that a human has not approved and the newsletter has not already
 * announced, with the promised notice period actually elapsed.*
 *
 * Three independent gates, per the README:
 *   1. `DELETE_DRY_RUN` (default on) blocks execution globally.
 *   2. A human moved the row `candidate → approved`.
 *   3. A *published* Leaving section moved it `approved → announced`, and
 *      `remove_after` is at least `min_notice_days` after that publication.
 *
 * Gate 3 is re-checked inside the same `UPDATE` that claims the row, not in the
 * route handler — see `claim()`.
 */

const DAY_MS = 86_400_000

type RemovalRow = typeof schema.removals.$inferSelect
type ItemRow = typeof schema.mediaItems.$inferSelect

/** Which connectors are usable right now. Passed in so `planRemoval` stays pure. */
export interface DeleteCapabilities {
  radarr: boolean
  sonarr: boolean
  jellyfin: boolean
  dryRun: boolean
}

/**
 * Which connector would perform the delete.
 *
 * **A season never routes to Sonarr.** Sonarr's API has no delete-one-season
 * operation — `DELETE /api/v3/series/{id}` removes the entire show. Approving
 * "Show S02" and losing all six seasons is the single worst thing this app
 * could do, so seasons go through Jellyfin's per-item delete or nowhere.
 */
export function routeFor(kind: string, caps: DeleteCapabilities): ExecutionPlanEntry['via'] {
  if (kind === 'movie') return caps.radarr ? 'radarr' : caps.jellyfin ? 'jellyfin' : 'none'
  if (kind === 'series') return caps.sonarr ? 'sonarr' : caps.jellyfin ? 'jellyfin' : 'none'
  if (kind === 'season') return caps.jellyfin ? 'jellyfin' : 'none'
  return 'none'
}

/**
 * Why this removal can or cannot be executed right now. Pure, so the UI can
 * explain itself and the tests can pin the gate without a database.
 */
export function planRemoval(
  removal: Pick<RemovalRow, 'id' | 'mediaItemId' | 'state' | 'removeAfter' | 'minNoticeDays' | 'announcedAt'>,
  item: Pick<ItemRow, 'title' | 'kind' | 'sizeBytes'> | null,
  caps: DeleteCapabilities,
  now: number,
): ExecutionPlanEntry {
  const blocks: ExecutionBlock[] = []

  if (!EXECUTABLE_FROM.includes(removal.state as (typeof EXECUTABLE_FROM)[number])) blocks.push('not_announced')
  if (removal.removeAfter === null || removal.removeAfter > now) blocks.push('remove_after_in_future')
  if (removal.announcedAt === null || removal.announcedAt + removal.minNoticeDays * DAY_MS > now) {
    blocks.push('notice_period_not_met')
  }
  if (!item) blocks.push('item_missing')

  const via = item ? routeFor(item.kind, caps) : 'none'
  if (via === 'none') blocks.push('no_arr_connection')
  if (caps.dryRun) blocks.push('dry_run')

  return {
    removalId: removal.id,
    mediaItemId: removal.mediaItemId,
    title: item?.title ?? '(item no longer in the library cache)',
    executable: blocks.length === 0,
    blocks,
    via,
    estimatedFreedBytes: item?.sizeBytes ?? null,
  }
}

export function capabilities(): DeleteCapabilities {
  return {
    radarr: Boolean(connectors.get('radarr')),
    sonarr: Boolean(connectors.get('sonarr')),
    jellyfin: Boolean(connectors.get('jellyfin')),
    dryRun: env.DELETE_DRY_RUN,
  }
}

function loadPlan(now: number, ids?: string[]): Array<{ removal: RemovalRow; item: ItemRow | null; plan: ExecutionPlanEntry }> {
  const rows = db
    .select({ removal: schema.removals, item: schema.mediaItems })
    .from(schema.removals)
    .leftJoin(schema.mediaItems, eq(schema.mediaItems.id, schema.removals.mediaItemId))
    .where(ids?.length ? inArray(schema.removals.id, ids) : inArray(schema.removals.state, [...EXECUTABLE_FROM]))
    .orderBy(asc(schema.removals.removeAfter))
    .all()

  const caps = capabilities()
  return rows.map(({ removal, item }) => ({ removal, item, plan: planRemoval(removal, item, caps, now) }))
}

/** What would happen, and why. Read-only — safe to call from a GET. */
export function executionPlan(now = Date.now(), ids?: string[]): ExecutionPlanEntry[] {
  return loadPlan(now, ids).map((r) => r.plan)
}

/**
 * Atomically claims a removal for execution.
 *
 * The whole gate lives in this one `WHERE`, so the check and the state
 * transition cannot be separated by anything — not a second request, not a
 * concurrently-firing cron, not a route handler that validated a stale read a
 * moment ago. `changes === 0` means someone else claimed it or the gate is not
 * satisfied, and either way the caller must not delete.
 */
function claim(removalId: string, now: number): boolean {
  const result = db
    .update(schema.removals)
    .set({ state: 'executing', executeError: null, updatedAt: now })
    .where(
      and(
        eq(schema.removals.id, removalId),
        eq(schema.removals.state, 'announced'),
        isNotNull(schema.removals.removeAfter),
        lte(schema.removals.removeAfter, now),
        isNotNull(schema.removals.announcedAt),
        sql`${schema.removals.announcedAt} + ${schema.removals.minNoticeDays} * ${DAY_MS} <= ${now}`,
      ),
    )
    .run()
  return result.changes === 1
}

/** Performs the actual delete. Only ever called on a successfully claimed row. */
async function performDelete(item: ItemRow, via: ExecutionPlanEntry['via']): Promise<{ freedBytes: number | null; detail: string }> {
  if (via === 'radarr' && item.tmdbId) {
    const radarr = connectors.require('radarr')
    const movie = await radarr.findByTmdbId(item.tmdbId)
    if (movie) {
      // addExclusion stops an import list from re-adding what was just announced
      // as leaving, which would otherwise undo the deletion within the hour.
      await radarr.deleteMovie(movie.id, { deleteFiles: true, addExclusion: true })
      return { freedBytes: movie.sizeOnDisk ?? item.sizeBytes, detail: `radarr movie ${movie.id}` }
    }
  }

  if (via === 'sonarr' && item.tvdbId) {
    const sonarr = connectors.require('sonarr')
    const series = await sonarr.findByTvdbId(item.tvdbId)
    if (series) {
      await sonarr.deleteSeries(series.id, { deleteFiles: true, addExclusion: true })
      return { freedBytes: series.statistics?.sizeOnDisk ?? item.sizeBytes, detail: `sonarr series ${series.id}` }
    }
  }

  // Either the route was Jellyfin to begin with (always, for a season), or the
  // *arr does not manage this item and Jellyfin is the remaining option.
  const jellyfin = connectors.get('jellyfin')
  if (!jellyfin) {
    throw new Error(
      `No connector can delete "${item.title}": the *arr does not manage it and Jellyfin is not configured.`,
    )
  }
  await jellyfin.deleteItem(item.jellyfinId)
  return { freedBytes: item.sizeBytes, detail: `jellyfin item ${item.jellyfinId}` }
}

export interface ExecutionSummary {
  dryRun: boolean
  executed: number
  skipped: number
  failed: number
  freedBytes: number
  entries: ExecutionPlanEntry[]
}

/**
 * Executes every removal that has cleared all three gates.
 *
 * Under `DELETE_DRY_RUN` this reports the plan and changes nothing — in
 * particular it does *not* move any row out of `announced`, so a dry run never
 * consumes a removal that a later real run should still act on.
 */
export async function executeDueRemovals(
  opts: { now?: number; ids?: string[]; actor?: string } = {},
): Promise<ExecutionSummary> {
  return recordJobRun('retention:execute', async () => {
    const now = opts.now ?? Date.now()
    const actor = opts.actor ?? 'system'
    const candidates = loadPlan(now, opts.ids)
    const dryRun = env.DELETE_DRY_RUN

    const summary: ExecutionSummary = {
      dryRun,
      executed: 0,
      skipped: 0,
      failed: 0,
      freedBytes: 0,
      entries: candidates.map((c) => c.plan),
    }

    if (dryRun) {
      summary.skipped = candidates.length
      audit({
        action: 'retention.execute',
        actor,
        dryRun: true,
        detail: { wouldExecute: candidates.filter((c) => c.plan.blocks.every((b) => b === 'dry_run')).length },
      })
      return summary
    }

    let anyDeleted = false
    for (const { removal, item, plan } of candidates) {
      if (!plan.executable || !item) {
        summary.skipped++
        continue
      }

      if (!claim(removal.id, now)) {
        // Lost the race, or the gate stopped holding between the read and here.
        summary.skipped++
        continue
      }

      try {
        const { freedBytes, detail } = await performDelete(item, plan.via)
        const finishedAt = Date.now()
        db.transaction((tx) => {
          tx.update(schema.removals)
            .set({ state: 'removed', executedAt: finishedAt, freedBytes, executeError: null, updatedAt: finishedAt })
            .where(eq(schema.removals.id, removal.id))
            .run()
          // Keep the library view honest until the next Jellyfin sync catches up.
          tx.update(schema.mediaItems)
            .set({ removedFromJellyfinAt: finishedAt })
            .where(eq(schema.mediaItems.id, item.id))
            .run()
        })

        summary.executed++
        summary.freedBytes += freedBytes ?? 0
        anyDeleted = true
        audit({
          action: 'retention.execute.item',
          targetKind: 'removal',
          targetId: removal.id,
          actor,
          detail: { title: item.title, via: plan.via, freedBytes, detail },
        })
      } catch (err) {
        const message = (err as Error).message
        db.update(schema.removals)
          .set({ state: 'failed', executeError: message, updatedAt: Date.now() })
          .where(eq(schema.removals.id, removal.id))
          .run()
        summary.failed++
        audit({
          action: 'retention.execute.fail',
          targetKind: 'removal',
          targetId: removal.id,
          actor,
          detail: { title: item.title, via: plan.via, error: message },
        })
      }
    }

    // Best-effort: without this Jellyfin keeps showing titles whose files are gone.
    if (anyDeleted) await connectors.get('jellyfin')?.refreshLibrary().catch(() => {})

    audit({
      action: 'retention.execute',
      actor,
      detail: { executed: summary.executed, failed: summary.failed, skipped: summary.skipped, freedBytes: summary.freedBytes },
    })
    return summary
  })
}

// ---------------------------------------------------------------- queue actions

/** `candidate → approved`, with either an explicit date or now + graceDays. */
export function approveRemoval(id: string, input: ApproveRemovalInput, actor: string): RemovalRow {
  const row = db.select().from(schema.removals).where(eq(schema.removals.id, id)).get()
  if (!row) throw Object.assign(new Error('Removal not found.'), { statusCode: 404 })
  if (row.state !== 'candidate' && row.state !== 'approved') {
    throw Object.assign(new Error(`Cannot approve a removal in state "${row.state}".`), { statusCode: 409 })
  }

  const now = Date.now()
  const removeAfter = input.removeAfter ?? now + (input.graceDays ?? 14) * DAY_MS
  const minNoticeDays = input.minNoticeDays ?? row.minNoticeDays

  // The notice period is measured from the announcing issue, which has not been
  // published yet — so a removeAfter sooner than the notice period can never be
  // satisfied and the item would sit in the queue looking approved forever.
  if (removeAfter < now + minNoticeDays * DAY_MS) {
    throw Object.assign(
      new Error(
        `remove_after must be at least ${minNoticeDays} days out — that is the notice period this item promises readers.`,
      ),
      { statusCode: 400 },
    )
  }

  db.update(schema.removals)
    .set({
      state: 'approved',
      removeAfter,
      minNoticeDays,
      decidedBy: actor,
      decidedAt: now,
      ...(input.note !== undefined ? { note: input.note } : {}),
      updatedAt: now,
    })
    .where(eq(schema.removals.id, id))
    .run()

  audit({
    action: 'retention.approve',
    targetKind: 'removal',
    targetId: id,
    actor,
    detail: { removeAfter, minNoticeDays },
  })
  return db.select().from(schema.removals).where(eq(schema.removals.id, id)).get()!
}

/** Spares an item — permanently, or until `days` have passed. Terminal either way. */
export function spareRemoval(id: string, input: SnoozeRemovalInput, actor: string): RemovalRow {
  const row = db.select().from(schema.removals).where(eq(schema.removals.id, id)).get()
  if (!row) throw Object.assign(new Error('Removal not found.'), { statusCode: 404 })
  if (row.state === 'removed' || row.state === 'executing') {
    throw Object.assign(new Error(`Cannot spare a removal in state "${row.state}".`), { statusCode: 409 })
  }

  const now = Date.now()
  db.update(schema.removals)
    .set({
      state: 'spared',
      snoozedUntil: input.days ? now + input.days * DAY_MS : null,
      decidedBy: actor,
      decidedAt: now,
      ...(input.note !== undefined ? { note: input.note } : {}),
      updatedAt: now,
    })
    .where(eq(schema.removals.id, id))
    .run()

  audit({ action: 'retention.spare', targetKind: 'removal', targetId: id, actor, detail: { days: input.days ?? null } })
  return db.select().from(schema.removals).where(eq(schema.removals.id, id)).get()!
}

/**
 * Puts a failed removal back in the queue. Safe because it restores
 * `announced`, not `removed` — every gate is re-checked at claim time, and
 * `announced_at` is preserved so the notice period is not restarted or skipped.
 */
export function retryRemoval(id: string, actor: string): RemovalRow {
  const row = db.select().from(schema.removals).where(eq(schema.removals.id, id)).get()
  if (!row) throw Object.assign(new Error('Removal not found.'), { statusCode: 404 })
  if (row.state !== 'failed') {
    throw Object.assign(new Error(`Only a failed removal can be retried (this one is "${row.state}").`), {
      statusCode: 409,
    })
  }
  if (row.announcedAt === null) {
    throw Object.assign(new Error('This removal was never announced, so it cannot return to the execution queue.'), {
      statusCode: 409,
    })
  }

  db.update(schema.removals)
    .set({ state: 'announced', executeError: null, updatedAt: Date.now() })
    .where(eq(schema.removals.id, id))
    .run()
  audit({ action: 'retention.retry', targetKind: 'removal', targetId: id, actor })
  return db.select().from(schema.removals).where(eq(schema.removals.id, id)).get()!
}
