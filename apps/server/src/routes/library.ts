import { and, asc, desc, eq, gte, inArray, isNull, lte, like, or, sql } from 'drizzle-orm'
import type { FastifyPluginAsync } from 'fastify'
import { LibraryQuery, type LibraryEntry, type MediaItemWithStats } from '@newsletarr/shared'
import { db, schema } from '../db/index.js'
import { syncJellyfinLibrary } from '../services/sync.js'
import { lastJobRun } from '../services/jobs.js'

function rowToItem(
  row: typeof schema.mediaItems.$inferSelect,
  stats: typeof schema.playStats.$inferSelect | null,
): MediaItemWithStats {
  let genres: string[] = []
  try {
    genres = JSON.parse(row.genresJson) as string[]
  } catch {
    genres = []
  }
  return {
    id: row.id,
    jellyfinId: row.jellyfinId,
    kind: row.kind as MediaItemWithStats['kind'],
    parentId: row.parentId,
    title: row.title,
    sortTitle: row.sortTitle,
    year: row.year,
    overview: row.overview,
    tmdbId: row.tmdbId,
    tvdbId: row.tvdbId,
    imdbId: row.imdbId,
    libraryId: row.libraryId,
    libraryName: row.libraryName,
    dateCreated: row.dateCreated,
    runtimeMin: row.runtimeMin,
    officialRating: row.officialRating,
    communityRating: row.communityRating,
    genres,
    posterTag: row.posterTag,
    isFavorite: row.isFavorite,
    sizeBytes: row.sizeBytes,
    childCount: row.childCount,
    lastSyncedAt: row.lastSyncedAt,
    removedFromJellyfinAt: row.removedFromJellyfinAt,
    stats: stats
      ? {
          mediaItemId: stats.mediaItemId,
          source: stats.source as 'jellystat' | 'jellyfin',
          playsTotal: stats.playsTotal,
          plays30d: stats.plays30d,
          plays90d: stats.plays90d,
          uniqueUsers90d: stats.uniqueUsers90d,
          lastPlayedAt: stats.lastPlayedAt,
          refreshedAt: stats.refreshedAt,
        }
      : null,
  }
}

/**
 * Season ordering key. `media_items` has no season number — Jellyfin gives one,
 * but only the name survives the sync — so the number is read back out of
 * "Season 12" / the numeric SortName. Anything without a number ("Specials")
 * sorts last, then alphabetically.
 */
function seasonSortKey(item: MediaItemWithStats): [number, string] {
  const num = /\d+/.exec(item.title)?.[0] ?? /\d+/.exec(item.sortTitle ?? '')?.[0]
  return [num === undefined ? Number.MAX_SAFE_INTEGER : Number(num), item.title]
}

function bySeasonOrder(a: MediaItemWithStats, b: MediaItemWithStats): number {
  const [an, at] = seasonSortKey(a)
  const [bn, bt] = seasonSortKey(b)
  return an - bn || at.localeCompare(bt)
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
  app.get('/api/library', async (req, reply) => {
    const parsed = LibraryQuery.safeParse(req.query)
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid query', issues: parsed.error.issues })
    const q = parsed.data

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
