import { z } from 'zod'

export const MediaKind = z.enum(['movie', 'series', 'season'])
export type MediaKind = z.infer<typeof MediaKind>

export const MediaItem = z.object({
  id: z.string(),
  jellyfinId: z.string(),
  kind: MediaKind,
  /** Season -> parent series, so newsletters can roll episodes up to "Show S02". */
  parentId: z.string().nullable(),
  title: z.string(),
  sortTitle: z.string().nullable(),
  year: z.number().int().nullable(),
  overview: z.string().nullable(),
  tmdbId: z.string().nullable(),
  tvdbId: z.string().nullable(),
  imdbId: z.string().nullable(),
  libraryId: z.string().nullable(),
  libraryName: z.string().nullable(),
  /** Jellyfin DateCreated, epoch ms. Drives "New this month". */
  dateCreated: z.number().nullable(),
  runtimeMin: z.number().int().nullable(),
  officialRating: z.string().nullable(),
  communityRating: z.number().nullable(),
  genres: z.array(z.string()),
  /** Jellyfin image tag — changes when the artwork changes, so it doubles as a cache key. */
  posterTag: z.string().nullable(),
  isFavorite: z.boolean(),
  sizeBytes: z.number().nullable(),
  childCount: z.number().int().nullable(),
  lastSyncedAt: z.number(),
  /** Set when a sync no longer sees the item; keeps history for published issues. */
  removedFromJellyfinAt: z.number().nullable(),
})
export type MediaItem = z.infer<typeof MediaItem>

export const PlayStats = z.object({
  mediaItemId: z.string(),
  source: z.enum(['jellystat', 'jellyfin']),
  playsTotal: z.number().int(),
  plays30d: z.number().int(),
  plays90d: z.number().int(),
  uniqueUsers90d: z.number().int(),
  lastPlayedAt: z.number().nullable(),
  refreshedAt: z.number(),
})
export type PlayStats = z.infer<typeof PlayStats>

export const MediaItemWithStats = MediaItem.extend({
  stats: PlayStats.nullable(),
})
export type MediaItemWithStats = z.infer<typeof MediaItemWithStats>

/**
 * One top-level row of the library list. A season never stands on its own when
 * its series is known — it hangs off the series entry instead, because a flat
 * list of a dozen rows all called "Season 1" tells the reader nothing about what
 * they are ticking.
 */
export const LibraryEntry = MediaItemWithStats.extend({
  /**
   * Every season of the series, not just the ones matching the query — the list
   * is a picker, so a narrow filter should not hide sibling seasons from the
   * dropdown. Empty for movies and for seasons whose series is not in the cache.
   */
  seasons: z.array(MediaItemWithStats),
  /** True when the series row itself did not match the query and is present only to carry its seasons. */
  seasonsOnly: z.boolean(),
})
export type LibraryEntry = z.infer<typeof LibraryEntry>

export const LibraryResponse = z.object({
  items: z.array(LibraryEntry),
  /** Count of matching rows *before* seasons are folded into their series, so it stays comparable to `limit`. */
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
})
export type LibraryResponse = z.infer<typeof LibraryResponse>

export const LibraryQuery = z.object({
  q: z.string().max(200).optional(),
  kind: MediaKind.optional(),
  libraryId: z.string().optional(),
  addedAfter: z.coerce.number().int().optional(),
  addedBefore: z.coerce.number().int().optional(),
  includeRemoved: z.coerce.boolean().default(false),
  sort: z.enum(['added_desc', 'added_asc', 'title_asc', 'plays_desc', 'plays_asc']).default('added_desc'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
})
export type LibraryQuery = z.infer<typeof LibraryQuery>

export const SyncSummary = z.object({
  scanned: z.number().int(),
  inserted: z.number().int(),
  updated: z.number().int(),
  markedRemoved: z.number().int(),
  durationMs: z.number().int(),
  warnings: z.array(z.string()),
})
export type SyncSummary = z.infer<typeof SyncSummary>

/** Anything with a future release date, from Sonarr/Radarr calendars or Jellyseerr. */
export const UpcomingItem = z.object({
  id: z.string(),
  source: z.enum(['sonarr', 'radarr', 'jellyseerr']),
  sourceId: z.string(),
  title: z.string(),
  year: z.number().int().nullable(),
  kind: z.enum(['movie', 'episode', 'season']),
  tmdbId: z.string().nullable(),
  tvdbId: z.string().nullable(),
  releaseAt: z.number().nullable(),
  releaseKind: z.enum(['airDate', 'digital', 'physical', 'inCinemas', 'unknown']),
  seasonNumber: z.number().int().nullable(),
  episodeNumber: z.number().int().nullable(),
  posterUrl: z.string().nullable(),
  requestedBy: z.string().nullable(),
  refreshedAt: z.number(),
})
export type UpcomingItem = z.infer<typeof UpcomingItem>
