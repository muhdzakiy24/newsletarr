import { randomUUID } from 'node:crypto'
import { and, eq, inArray, isNull, lt } from 'drizzle-orm'
import type { SyncSummary } from '@newsletarr/shared'
import { db, schema } from '../db/index.js'
import { connectors } from '../connectors/registry.js'
import { sumMediaSourceSize, ticksToMinutes, type JfItem } from '../connectors/jellyfin.js'
import { recordJobRun } from './jobs.js'

/** Jellyfin item types worth tracking. Episodes roll up to seasons for newsletters. */
const TRACKED_TYPES = ['Movie', 'Series', 'Season']

function mapKind(type: string): 'movie' | 'series' | 'season' | null {
  if (type === 'Movie') return 'movie'
  if (type === 'Series') return 'series'
  if (type === 'Season') return 'season'
  return null
}

function parseDate(value: string | undefined): number | null {
  if (!value) return null
  const t = Date.parse(value)
  return Number.isNaN(t) ? null : t
}

/**
 * Pulls the Jellyfin library into the local cache. Idempotent: existing rows are
 * updated in place so DateCreated (the basis of "New this month") stays stable,
 * and items that vanish are soft-deleted rather than dropped — a published issue
 * must still be able to name what it announced.
 */
export async function syncJellyfinLibrary(signal?: AbortSignal): Promise<SyncSummary> {
  const startedAt = Date.now()
  const warnings: string[] = []
  let scanned = 0
  let inserted = 0
  let updated = 0

  return recordJobRun('sync:jellyfin', async () => {
    const jellyfin = connectors.require('jellyfin')
    const userId = await jellyfin.resolveUserId()
    if (!userId) {
      warnings.push(
        'Could not resolve a Jellyfin user — favorites and play counts will be unavailable. ' +
          'Grant the API key admin rights, or set extra.userId on the connection.',
      )
    }

    /**
     * Read before the items so each upsert can carry its own membership. Null,
     * not an empty map, when the read fails: writing `'[]'` for everything would
     * turn a Jellyfin hiccup into "no title is in any collection", which reads
     * as "no title is shielded" to every retention rule.
     */
    let collections: Map<string, string[]> | null = null
    try {
      collections = await jellyfin.collectionMembers(userId, signal)
    } catch (err) {
      warnings.push(
        `Collections could not be read (${(err as Error).message}); membership is left as it was, ` +
          'and rules with a collection shield will skip the items it covers.',
      )
    }

    const libraries = (await jellyfin.libraries()).filter(
      (l) => l.CollectionType === 'movies' || l.CollectionType === 'tvshows' || !l.CollectionType,
    )
    if (libraries.length === 0) warnings.push('Jellyfin reported no movie or TV libraries.')

    const scannedLibraryIds: string[] = []
    /** Jellyfin id -> internal id, for resolving season → series parents. */
    const idMap = new Map<string, string>()
    const pendingParents: Array<{ childJellyfinId: string; parentJellyfinId: string }> = []

    for (const library of libraries) {
      scannedLibraryIds.push(library.ItemId)
      try {
        for await (const item of jellyfin.iterateItems({
          parentId: library.ItemId,
          types: TRACKED_TYPES,
          userId,
          signal,
        })) {
          const kind = mapKind(item.Type)
          if (!kind) continue
          scanned++

          const row = upsertItem(item, kind, library.Name, library.ItemId, collections)
          if (row.created) inserted++
          else updated++
          idMap.set(item.Id, row.id)

          const parentJf = kind === 'season' ? (item.SeriesId ?? item.ParentId) : null
          if (parentJf) pendingParents.push({ childJellyfinId: item.Id, parentJellyfinId: parentJf })
        }
      } catch (err) {
        warnings.push(`Library "${library.Name}" failed to sync: ${(err as Error).message}`)
      }
    }

    // Second pass: seasons can be seen before their series, so link parents last.
    for (const link of pendingParents) {
      const childId = idMap.get(link.childJellyfinId)
      const parentId =
        idMap.get(link.parentJellyfinId) ??
        db
          .select({ id: schema.mediaItems.id })
          .from(schema.mediaItems)
          .where(eq(schema.mediaItems.jellyfinId, link.parentJellyfinId))
          .get()?.id
      if (childId && parentId) {
        db.update(schema.mediaItems).set({ parentId }).where(eq(schema.mediaItems.id, childId)).run()
      }
    }

    let markedRemoved = 0
    if (scannedLibraryIds.length > 0) {
      const stale = db
        .select({ id: schema.mediaItems.id })
        .from(schema.mediaItems)
        .where(
          and(
            inArray(schema.mediaItems.libraryId, scannedLibraryIds),
            lt(schema.mediaItems.lastSyncedAt, startedAt),
            isNull(schema.mediaItems.removedFromJellyfinAt),
          ),
        )
        .all()

      for (const s of stale) {
        db.update(schema.mediaItems)
          .set({ removedFromJellyfinAt: Date.now() })
          .where(eq(schema.mediaItems.id, s.id))
          .run()
        markedRemoved++
      }
    }

    return {
      scanned,
      inserted,
      updated,
      markedRemoved,
      durationMs: Date.now() - startedAt,
      warnings,
    }
  })
}

function upsertItem(
  item: JfItem,
  kind: 'movie' | 'series' | 'season',
  libraryName: string,
  libraryId: string,
  collections: Map<string, string[]> | null,
): { id: string; created: boolean } {
  const now = Date.now()
  const providers = item.ProviderIds ?? {}
  const fields = {
    kind,
    title: item.Name,
    sortTitle: item.SortName ?? null,
    year: item.ProductionYear ?? null,
    overview: item.Overview ?? null,
    tmdbId: providers['Tmdb'] ?? null,
    tvdbId: providers['Tvdb'] ?? null,
    imdbId: providers['Imdb'] ?? null,
    libraryId,
    libraryName,
    dateCreated: parseDate(item.DateCreated),
    runtimeMin: ticksToMinutes(item.RunTimeTicks),
    officialRating: item.OfficialRating ?? null,
    communityRating: item.CommunityRating ?? null,
    genresJson: JSON.stringify(item.Genres ?? []),
    // Omitted entirely when the collection read failed, so the previous answer
    // survives rather than being overwritten with "in nothing".
    ...(collections ? { collectionsJson: JSON.stringify(collections.get(item.Id) ?? []) } : {}),
    posterTag: item.ImageTags?.['Primary'] ?? null,
    isFavorite: item.UserData?.IsFavorite ?? false,
    sizeBytes: sumMediaSourceSize(item),
    childCount: item.ChildCount ?? item.RecursiveItemCount ?? null,
    lastSyncedAt: now,
    // Reappearing items are un-deleted.
    removedFromJellyfinAt: null,
  }

  const existing = db
    .select({ id: schema.mediaItems.id })
    .from(schema.mediaItems)
    .where(eq(schema.mediaItems.jellyfinId, item.Id))
    .get()

  if (existing) {
    db.update(schema.mediaItems).set(fields).where(eq(schema.mediaItems.id, existing.id)).run()
    return { id: existing.id, created: false }
  }

  const id = randomUUID()
  db.insert(schema.mediaItems)
    .values({ id, jellyfinId: item.Id, parentId: null, ...fields })
    .run()
  return { id, created: true }
}
