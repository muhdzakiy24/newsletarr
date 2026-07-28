import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm'
import { RetentionFilter, RetentionRuleInput, type RetentionRule } from '@newsletarr/shared'
import { db, schema } from '../db/index.js'
import { parseJson } from '../util.js'
import { audit, recordJobRun } from './jobs.js'
import { playStatsEverSynced } from './playstats.js'

/**
 * Turns retention rules into `candidate` removals.
 *
 * Nothing here deletes anything — a candidate is a *suggestion* that a human
 * still has to approve, and the executor will not touch a row that has not also
 * been published in a "Leaving" issue. See `services/executor.ts`.
 */

const DAY_MS = 86_400_000

export type ItemForRules = {
  id: string
  kind: string
  libraryId: string | null
  dateCreated: number | null
  communityRating: number | null
  sizeBytes: number | null
  isFavorite: boolean
  genres: string[]
  playsTotal: number
  lastPlayedAt: number | null
}

/**
 * Whether one item satisfies one filter.
 *
 * **Every unknown answers "no".** A null added-date, an unrated title, an
 * unknown file size — each of those means the app cannot show the filter is
 * satisfied, and the safe reading of "cannot show" is "do not propose deleting
 * it". Flipping any of these to a permissive default turns a missing field into
 * a deletion.
 */
export function matchesFilter(item: ItemForRules, filter: RetentionFilter, now: number): boolean {
  if (!filter.kinds.includes(item.kind as RetentionFilter['kinds'][number])) return false
  if (filter.libraryIds.length > 0 && (!item.libraryId || !filter.libraryIds.includes(item.libraryId))) return false

  if (filter.addedBeforeDays !== null) {
    if (item.dateCreated === null) return false
    if (item.dateCreated > now - filter.addedBeforeDays * DAY_MS) return false
  }

  if (filter.noPlaysInDays !== null) {
    // No plays in the window. A null last-played is a genuine "never played"
    // only because `syncPlayStats` writes an explicit zero row for every item
    // and rule evaluation refuses to run before that has happened once.
    if (item.lastPlayedAt !== null && item.lastPlayedAt >= now - filter.noPlaysInDays * DAY_MS) return false
  }

  if (filter.maxPlaysTotal !== null && item.playsTotal > filter.maxPlaysTotal) return false
  if (filter.excludeFavorites && item.isFavorite) return false

  if (filter.excludeGenres.length > 0) {
    const lowered = item.genres.map((g) => g.toLowerCase())
    if (filter.excludeGenres.some((g) => lowered.includes(g.toLowerCase()))) return false
  }

  if (filter.maxCommunityRating !== null) {
    if (item.communityRating === null) return false
    if (item.communityRating > filter.maxCommunityRating) return false
  }

  if (filter.minSizeBytes !== null) {
    if (item.sizeBytes === null) return false
    if (item.sizeBytes < filter.minSizeBytes) return false
  }

  return true
}

/** Plain-language "why is this here", shown in the queue and in the newsletter. */
export function explainMatch(item: ItemForRules, filter: RetentionFilter, now: number): string {
  const parts: string[] = []
  if (filter.addedBeforeDays !== null && item.dateCreated !== null) {
    parts.push(`added ${Math.floor((now - item.dateCreated) / DAY_MS)} days ago`)
  }
  parts.push(
    item.lastPlayedAt === null
      ? 'never played'
      : `last played ${Math.floor((now - item.lastPlayedAt) / DAY_MS)} days ago`,
  )
  if (item.playsTotal > 0) parts.push(`${item.playsTotal} plays total`)
  if (item.sizeBytes) parts.push(`${(item.sizeBytes / 1e9).toFixed(1)} GB`)
  return parts.join(', ')
}

function toRule(row: typeof schema.retentionRules.$inferSelect): RetentionRule {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    priority: row.priority,
    action: row.action as RetentionRule['action'],
    graceDays: row.graceDays,
    minNoticeDays: row.minNoticeDays,
    filter: RetentionFilter.parse(parseJson<unknown>(row.filterJson, {})),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function listRules(): RetentionRule[] {
  return db
    .select()
    .from(schema.retentionRules)
    .orderBy(asc(schema.retentionRules.priority), asc(schema.retentionRules.createdAt))
    .all()
    .map(toRule)
}

export function upsertRule(input: RetentionRuleInput, id?: string): RetentionRule {
  const now = Date.now()
  const values = {
    name: input.name,
    enabled: input.enabled,
    priority: input.priority,
    action: input.action,
    graceDays: input.graceDays,
    minNoticeDays: input.minNoticeDays,
    filterJson: JSON.stringify(input.filter),
    updatedAt: now,
  }
  const ruleId = id ?? randomUUID()
  if (id) {
    db.update(schema.retentionRules).set(values).where(eq(schema.retentionRules.id, id)).run()
  } else {
    db.insert(schema.retentionRules)
      .values({ id: ruleId, ...values, createdAt: now })
      .run()
  }
  audit({ action: id ? 'retention.rule.update' : 'retention.rule.create', targetKind: 'retention_rule', targetId: ruleId, actor: 'web', detail: { name: input.name } })
  return toRule(db.select().from(schema.retentionRules).where(eq(schema.retentionRules.id, ruleId)).get()!)
}

export interface ScanSummary {
  evaluated: number
  rulesRun: number
  created: number
  protectedCount: number
  warnings: string[]
}

/**
 * Evaluates every enabled rule and records new candidates.
 *
 * `protect` rules run first and shield an item from every `suggest` rule, which
 * is the only reason priority ordering matters. Items that already carry a live
 * removal, or a spare that has not lapsed, are skipped — the partial unique
 * index on `removals` would reject them anyway, but failing a whole scan on a
 * constraint error is a bad way to find that out.
 */
export async function scanForCandidates(now = Date.now(), actor = 'system'): Promise<ScanSummary> {
  return recordJobRun('retention:scan', async () => {
    const warnings: string[] = []

    if (!playStatsEverSynced()) {
      throw Object.assign(
        new Error(
          'Playback statistics have never been synced, so every item would look unwatched. ' +
            'Run a Jellystat sync before scanning for removal candidates.',
        ),
        { statusCode: 409 },
      )
    }

    const rules = listRules().filter((r) => r.enabled)
    const runnable = rules.filter((rule) => {
      if (rule.filter.excludeCollections.length > 0) {
        // Collection membership is not synced yet (milestone 2). Silently
        // ignoring a "Keep Forever" shield would delete exactly the titles the
        // operator believed were protected, so the rule refuses to run instead.
        warnings.push(
          `Rule "${rule.name}" is skipped: it excludes collections (${rule.filter.excludeCollections.join(', ')}), ` +
            'and collection membership is not synced yet. Remove that filter to enable the rule.',
        )
        return false
      }
      return true
    })

    const rows = db
      .select({ item: schema.mediaItems, stats: schema.playStats })
      .from(schema.mediaItems)
      .leftJoin(schema.playStats, eq(schema.playStats.mediaItemId, schema.mediaItems.id))
      .where(isNull(schema.mediaItems.removedFromJellyfinAt))
      .all()

    const items: ItemForRules[] = rows.map(({ item, stats }) => ({
      id: item.id,
      kind: item.kind,
      libraryId: item.libraryId,
      dateCreated: item.dateCreated,
      communityRating: item.communityRating,
      sizeBytes: item.sizeBytes,
      isFavorite: item.isFavorite,
      genres: parseJson<string[]>(item.genresJson, []),
      playsTotal: stats?.playsTotal ?? 0,
      lastPlayedAt: stats?.lastPlayedAt ?? null,
    }))

    // Anything with a live removal, or a spare that has not lapsed, is off limits.
    const blocked = new Set(
      db
        .select({ mediaItemId: schema.removals.mediaItemId })
        .from(schema.removals)
        .where(
          or(
            inArray(schema.removals.state, ['candidate', 'approved', 'announced', 'executing', 'removed', 'failed']),
            and(eq(schema.removals.state, 'spared'), isNull(schema.removals.snoozedUntil)),
          ),
        )
        .all()
        .map((r) => r.mediaItemId),
    )
    for (const row of db.select().from(schema.removals).where(eq(schema.removals.state, 'spared')).all()) {
      if (row.snoozedUntil !== null && row.snoozedUntil > now) blocked.add(row.mediaItemId)
    }

    const shielded = new Set<string>()
    for (const rule of runnable.filter((r) => r.action === 'protect')) {
      for (const item of items) {
        if (matchesFilter(item, rule.filter, now)) shielded.add(item.id)
      }
    }

    let created = 0
    db.transaction((tx) => {
      for (const rule of runnable.filter((r) => r.action === 'suggest')) {
        for (const item of items) {
          if (shielded.has(item.id) || blocked.has(item.id)) continue
          if (!matchesFilter(item, rule.filter, now)) continue

          tx.insert(schema.removals)
            .values({
              id: randomUUID(),
              mediaItemId: item.id,
              ruleId: rule.id,
              state: 'candidate',
              reason: `${rule.name} — ${explainMatch(item, rule.filter, now)}`,
              removeAfter: null,
              minNoticeDays: rule.minNoticeDays,
              createdAt: now,
              updatedAt: now,
            })
            .run()
          // One candidate per item, whichever rule got there first.
          blocked.add(item.id)
          created++
        }
      }
    })

    audit({
      action: 'retention.scan',
      actor,
      detail: { evaluated: items.length, rulesRun: runnable.length, created, protected: shielded.size },
    })

    return { evaluated: items.length, rulesRun: runnable.length, created, protectedCount: shielded.size, warnings }
  })
}
