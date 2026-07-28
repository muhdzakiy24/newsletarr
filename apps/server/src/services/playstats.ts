import { isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { connectors } from '../connectors/registry.js'
import { recordJobRun } from './jobs.js'

/**
 * Jellystat playback history → the local `play_stats` cache.
 *
 * This is the input to every retention rule, which makes it the most
 * safety-relevant sync in the app: a rule reasons about "nobody has watched
 * this", and if the numbers are missing or stale the rule proposes deleting
 * things people are actually watching.
 *
 * Two consequences shape the design:
 *
 *  - **A row is written for every cached item, including zeros.** Absence of a
 *    Jellystat record genuinely means "never played", but only *after* a
 *    successful sync. Writing the zero explicitly is what lets rule evaluation
 *    tell "we know it has no plays" apart from "we have never looked", and the
 *    difference between those two on a fresh install is the whole library.
 *  - **Lifetime totals and last-played come from different endpoints.** The
 *    activity log is only read back 90 days, so `plays_total` comes from
 *    Jellystat's own counter and `last_played_at` is the max of the log and
 *    `getLibraryLastPlayed` — otherwise anything untouched for over 90 days
 *    reports `null`, and a rule reading that as "no data" would skip exactly
 *    the items it is meant to catch.
 */
export interface PlayStatsSummary {
  items: number
  withPlays: number
  durationMs: number
  warnings: string[]
}

export async function syncPlayStats(now = Date.now()): Promise<PlayStatsSummary> {
  return recordJobRun('sync:playstats', async () => {
    const startedAt = Date.now()
    const warnings: string[] = []
    const jellystat = connectors.require('jellystat')

    const aggregates = await jellystat.playbackAggregates(90, now)

    // Lifetime counters. Series/movie level only — Jellystat reports no season
    // rows here, so seasons keep whatever the activity log gave them.
    let totals = new Map<string, { timesPlayed: number; secondsPlayed: number }>()
    try {
      totals = await jellystat.libraryPlayTotals()
    } catch (err) {
      warnings.push(
        `Lifetime play counts unavailable (${(err as Error).message}); falling back to the 90-day activity log.`,
      )
    }

    /**
     * True last-played, which can predate the 90-day activity window. One row
     * per episode per user and unordered, so `libraryLastPlayed` already keeps
     * the max per item; this keeps the max across libraries.
     */
    const lastPlayed = new Map<string, number>()
    try {
      for (const library of await jellystat.libraries()) {
        try {
          for (const [jellyfinId, ts] of await jellystat.libraryLastPlayed(library.id, now)) {
            const seen = lastPlayed.get(jellyfinId)
            if (seen === undefined || ts > seen) lastPlayed.set(jellyfinId, ts)
          }
        } catch (err) {
          warnings.push(`Last-played unavailable for library "${library.name}": ${(err as Error).message}`)
        }
      }
    } catch (err) {
      warnings.push(`Could not list Jellystat libraries: ${(err as Error).message}`)
    }

    const items = db
      .select({ id: schema.mediaItems.id, jellyfinId: schema.mediaItems.jellyfinId })
      .from(schema.mediaItems)
      .where(isNull(schema.mediaItems.removedFromJellyfinAt))
      .all()

    let withPlays = 0
    db.transaction((tx) => {
      for (const item of items) {
        const agg = aggregates.get(item.jellyfinId)
        const total = totals.get(item.jellyfinId)

        // Prefer Jellystat's lifetime counter; the log only reaches back 90 days.
        const playsTotal = total?.timesPlayed ?? agg?.plays90d ?? 0
        const fromLog = agg?.lastPlayedAt ?? null
        const fromEndpoint = lastPlayed.get(item.jellyfinId) ?? null
        const lastPlayedAt =
          fromLog !== null && fromEndpoint !== null ? Math.max(fromLog, fromEndpoint) : (fromLog ?? fromEndpoint)

        if (playsTotal > 0 || lastPlayedAt !== null) withPlays++

        const values = {
          mediaItemId: item.id,
          source: 'jellystat',
          playsTotal,
          plays30d: agg?.plays30d ?? 0,
          plays90d: agg?.plays90d ?? 0,
          uniqueUsers90d: agg?.uniqueUsers90d ?? 0,
          lastPlayedAt,
          refreshedAt: now,
        }

        tx.insert(schema.playStats)
          .values(values)
          .onConflictDoUpdate({ target: schema.playStats.mediaItemId, set: values })
          .run()
      }
    })

    return { items: items.length, withPlays, durationMs: Date.now() - startedAt, warnings }
  })
}

/**
 * Whether playback statistics have ever been collected successfully. Rule
 * evaluation refuses to run until this is true — on a never-synced database
 * every item reads as "zero plays", which would make the entire library a
 * deletion candidate at once.
 */
export function playStatsEverSynced(): boolean {
  const row = db
    .select({ mediaItemId: schema.playStats.mediaItemId })
    .from(schema.playStats)
    .limit(1)
    .get()
  return Boolean(row)
}
