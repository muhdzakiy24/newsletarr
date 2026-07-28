import { and, asc, desc, eq, gte, inArray, isNull, lte, like, or, sql } from 'drizzle-orm'
import type { FastifyPluginAsync } from 'fastify'
import { LibraryQuery, type LibraryEntry, type MediaItemWithStats } from '@newsletarr/shared'
import { db, schema } from '../db/index.js'
import { syncJellyfinLibrary } from '../services/sync.js'
import { lastJobRun } from '../services/jobs.js'
import { seasonNumber } from '../services/seasons.js'
import { parseJson, parseOr400 } from '../util.js'

/**
 * Row → API shape. `media_items` and `play_stats` hold no secrets and their
 * columns match `MediaItemWithStats` one-for-one, so the only real work is
 * swapping the `genres_json` column for the parsed array.
 */
function rowToItem(
  row: typeof schema.mediaItems.$inferSelect,
  stats: typeof schema.playStats.$inferSelect | null,
): MediaItemWithStats {
  const { genresJson, ...rest } = row
  return {
    ...rest,
    kind: row.kind as MediaItemWithStats['kind'],
    genres: parseJson<string[]>(genresJson, []),
    stats: stats ? { ...stats, source: stats.source as 'jellystat' | 'jellyfin' } : null,
  }
}

/** Anything without a number in its name ("Specials") sorts last, then alphabetically. */
function bySeasonOrder(a: MediaItemWithStats, b: MediaItemWithStats): number {
  const an = seasonNumber(a) ?? Number.MAX_SAFE_INTEGER
  const bn = seasonNumber(b) ?? Number.MAX_SAFE_INTEGER
  return an - bn || a.title.localeCompare(b.title)
}

/** Loads rows by id with their play stats, in one query. */
function itemsByIds(ids: string[]): MediaItemWithStats[] {
  if (ids.length === 0) return []
  return db
    .select({ item: schema.mediaItems, stats: schema.playStats })
    .from(schema.mediaItems)
    .leftJoin(schema.playStats, eq(schema.playStats.mediaItemId, schema.mediaItems.id))
    .where(inArray(schema.mediaItems.id, ids))
    .all()
    .map((r) => rowToItem(r.item, r.stats))
}

/**
 * Folds season rows into their series so the list has one row per show.
 *
 * The result keeps the order the query produced: a group lands where its first
 * matching row appeared, which is what makes "newest first" still read correctly
 * when a two-year-old series shows up because one new season landed this month.
 * A series pulled in only to host its seasons is marked `seasonsOnly`.
 */
function groupSeasons(matches: MediaItemWithStats[], includeRemoved: boolean): LibraryEntry[] {
  /** Group keys in first-appearance order: a series id, or the row's own id. */
  const order: string[] = []
  const seen = new Set<string>()
  /** Rows that matched in their own right, by group key. */
  const own = new Map<string, MediaItemWithStats>()

  for (const item of matches) {
    const key = item.kind === 'season' && item.parentId ? item.parentId : item.id
    if (!seen.has(key)) {
      seen.add(key)
      order.push(key)
    }
    if (key === item.id) own.set(key, item)
  }

  const parents = new Map(itemsByIds(order.filter((key) => !own.has(key))).map((p) => [p.id, p]))

  const entries: LibraryEntry[] = []
  for (const key of order) {
    const matched = own.get(key)
    if (matched) {
      entries.push({ ...matched, seasons: [], seasonsOnly: false })
      continue
    }
    const parent = parents.get(key)
    if (parent) {
      entries.push({ ...parent, seasons: [], seasonsOnly: true })
      continue
    }
    // Defensive: `parent_id REFERENCES media_items(id) ON DELETE SET NULL` means
    // a season cannot point at a series that is not there. If one ever does, keep
    // it flat rather than dropping it from the page.
    for (const season of matches.filter((m) => m.parentId === key)) {
      entries.push({ ...season, seasons: [], seasonsOnly: false })
    }
  }

  const seriesEntries = new Map(entries.filter((e) => e.kind === 'series').map((e) => [e.id, e]))
  if (seriesEntries.size > 0) {
    const filters = [inArray(schema.mediaItems.parentId, [...seriesEntries.keys()])]
    if (!includeRemoved) filters.push(isNull(schema.mediaItems.removedFromJellyfinAt))
    const seasons = db
      .select({ item: schema.mediaItems, stats: schema.playStats })
      .from(schema.mediaItems)
      .leftJoin(schema.playStats, eq(schema.playStats.mediaItemId, schema.mediaItems.id))
      .where(and(...filters))
      .all()
      .map((r) => rowToItem(r.item, r.stats))
    for (const season of seasons) seriesEntries.get(season.parentId ?? '')?.seasons.push(season)
    for (const entry of seriesEntries.values()) entry.seasons.sort(bySeasonOrder)
  }

  return entries
}

export const libraryRoutes: FastifyPluginAsync = async (app) => {
  app.get('/api/library', async (req) => {
    const q = parseOr400(LibraryQuery, req.query)

    const filters = []
    if (!q.includeRemoved) filters.push(isNull(schema.mediaItems.removedFromJellyfinAt))
    if (q.kind) filters.push(eq(schema.mediaItems.kind, q.kind))
    if (q.libraryId) filters.push(eq(schema.mediaItems.libraryId, q.libraryId))
    if (q.addedAfter) filters.push(gte(schema.mediaItems.dateCreated, q.addedAfter))
    if (q.addedBefore) filters.push(lte(schema.mediaItems.dateCreated, q.addedBefore))
    if (q.q) {
      const needle = `%${q.q}%`
      filters.push(or(like(schema.mediaItems.title, needle), like(schema.mediaItems.sortTitle, needle)))
    }
    const where = filters.length ? and(...filters) : undefined

    const orderBy = {
      added_desc: desc(schema.mediaItems.dateCreated),
      added_asc: asc(schema.mediaItems.dateCreated),
      title_asc: asc(sql`COALESCE(${schema.mediaItems.sortTitle}, ${schema.mediaItems.title})`),
      plays_desc: desc(sql`COALESCE(${schema.playStats.playsTotal}, -1)`),
      plays_asc: asc(sql`COALESCE(${schema.playStats.playsTotal}, 999999)`),
    }[q.sort]

    const rows = db
      .select({ item: schema.mediaItems, stats: schema.playStats })
      .from(schema.mediaItems)
      .leftJoin(schema.playStats, eq(schema.playStats.mediaItemId, schema.mediaItems.id))
      .where(where)
      .orderBy(orderBy)
      .limit(q.limit)
      .offset(q.offset)
      .all()

    const total = db
      .select({ n: sql<number>`count(*)` })
      .from(schema.mediaItems)
      .where(where)
      .get()

    return {
      items: groupSeasons(
        rows.map((r) => rowToItem(r.item, r.stats)),
        q.includeRemoved,
      ),
      total: total?.n ?? 0,
      limit: q.limit,
      offset: q.offset,
    }
  })

  app.get('/api/library/libraries', async () => {
    return db
      .select({
        libraryId: schema.mediaItems.libraryId,
        libraryName: schema.mediaItems.libraryName,
        count: sql<number>`count(*)`,
      })
      .from(schema.mediaItems)
      .where(isNull(schema.mediaItems.removedFromJellyfinAt))
      .groupBy(schema.mediaItems.libraryId, schema.mediaItems.libraryName)
      .all()
  })

  app.get('/api/library/sync/status', async () => {
    const run = lastJobRun('sync:jellyfin')
    const counts = db
      .select({ n: sql<number>`count(*)` })
      .from(schema.mediaItems)
      .where(isNull(schema.mediaItems.removedFromJellyfinAt))
      .get()
    return { lastRun: run ?? null, itemCount: counts?.n ?? 0 }
  })

  /**
   * Runs a sync inline. Fine for a self-hosted library of a few thousand items;
   * if this ever gets slow enough to time out a request, move it behind the
   * scheduler and poll /api/library/sync/status instead.
   */
  app.post('/api/library/sync', async (_req, reply) => {
    try {
      const summary = await syncJellyfinLibrary()
      return summary
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message })
    }
  })
}
