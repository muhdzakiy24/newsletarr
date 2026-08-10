import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, isNull, notInArray, or } from 'drizzle-orm'
import {
  RetentionFilter,
  RetentionRuleInput,
  TERMINAL_REMOVAL_STATES,
  type CreateRemovalInput,
  type RetentionRule,
} from '@newsletarr/shared'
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
  /** Null = membership has never been synced for this item, not "in none". */
  collections: string[] | null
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

  if (filter.excludeCollections.length > 0) {
    // Unknown membership answers "no" like every other unknown: a shield the app
    // has not read yet must never read as a shield that is not there.
    if (item.collections === null) return false
    const lowered = item.collections.map((c) => c.toLowerCase())
    if (filter.excludeCollections.some((c) => lowered.includes(c.toLowerCase()))) return false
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

/**
 * The manual way into the queue: one hand-picked item, no rule involved.
 *
 * A rule answers "is this stale?"; sometimes the honest answer is "no, and I
 * want it gone anyway". So this skips `matchesFilter` entirely — but it stops
 * at `candidate`, exactly where a scan stops, because every gate after that
 * point (approve, announce, notice period) is what makes the deletion safe.
 * `ruleId` stays null, which is also how the queue can tell the two apart.
 */
export function nominateRemoval(
  input: CreateRemovalInput,
  actor: string,
): typeof schema.removals.$inferSelect {
  const item = db.select().from(schema.mediaItems).where(eq(schema.mediaItems.id, input.mediaItemId)).get()
  if (!item) throw Object.assign(new Error('Media item not found.'), { statusCode: 404 })
  if (item.removedFromJellyfinAt !== null) {
    throw Object.assign(new Error(`"${item.title}" is already gone from Jellyfin.`), { statusCode: 409 })
  }

  // Same set the partial unique index uses, so this reports a conflict the
  // database would otherwise raise as an opaque constraint error. A `spared`
  // row is not live, and nominating by hand is exactly how you overrule one.
  const live = db
    .select()
    .from(schema.removals)
    .where(
      and(
        eq(schema.removals.mediaItemId, input.mediaItemId),
        notInArray(schema.removals.state, [...TERMINAL_REMOVAL_STATES]),
      ),
    )
    .get()
  if (live) {
    throw Object.assign(new Error(`"${item.title}" is already in the removal queue (${live.state}).`), {
      statusCode: 409,
    })
  }

  const now = Date.now()
  const id = randomUUID()
  db.insert(schema.removals)
    .values({
      id,
      mediaItemId: item.id,
      ruleId: null,
      state: 'candidate',
      reason: input.reason ?? `Chosen for removal by ${actor}`,
      removeAfter: null,
      createdAt: now,
      updatedAt: now,
    })
    .run()

  audit({
    action: 'retention.nominate',
    targetKind: 'removal',
    targetId: id,
    actor,
    detail: { title: item.title, kind: item.kind },
  })
  return db.select().from(schema.removals).where(eq(schema.removals.id, id)).get()!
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
      collections: item.collectionsJson === null ? null : parseJson<string[]>(item.collectionsJson, []),
      playsTotal: stats?.playsTotal ?? 0,
      lastPlayedAt: stats?.lastPlayedAt ?? null,
    }))

    // A collection shield skips items whose membership is unknown, so say so
    // rather than reporting an honest-looking zero.
    const unknownCollections = items.filter((i) => i.collections === null).length
    if (unknownCollections > 0 && rules.some((r) => r.filter.excludeCollections.length > 0)) {
      warnings.push(
        `${unknownCollections} item(s) have no synced collection membership, so rules with a collection ` +
          'shield skip them. Run a Jellyfin library sync.',
      )
    }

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
    for (const rule of rules.filter((r) => r.action === 'protect')) {
      for (const item of items) {
        if (matchesFilter(item, rule.filter, now)) shielded.add(item.id)
      }
    }

    let created = 0
    db.transaction((tx) => {
      for (const rule of rules.filter((r) => r.action === 'suggest')) {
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
      detail: { evaluated: items.length, rulesRun: rules.length, created, protected: shielded.size },
    })

    return { evaluated: items.length, rulesRun: rules.length, created, protectedCount: shielded.size, warnings }
  })
}
