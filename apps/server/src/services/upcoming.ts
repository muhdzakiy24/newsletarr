import { randomUUID } from 'node:crypto'
import { and, inArray, lt } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { connectors } from '../connectors/registry.js'
import { recordJobRun } from './jobs.js'
import { JellyseerrConnector, SEERR_REQUEST_STATUS, type SeerrRequest } from '../connectors/jellyseerr.js'
import type { RadarrMovie, SonarrEpisode } from '../connectors/arr.js'

/**
 * The *arr calendars → `upcoming_items`, with Jellyseerr supplying "who asked
 * for this". The newsletter side already reads the table (`collectUpcoming` in
 * `services/issue.ts`) and collapses per-episode rows to a season, so nothing
 * here needs to know about periods or grouping.
 *
 * Neither *arr knows about requests and Jellyseerr knows no release dates, so
 * the join is on tmdbId (movies) / tvdbId (series) — the only ids both sides
 * carry.
 */
export interface UpcomingRow {
  source: 'radarr' | 'sonarr'
  sourceId: string
  title: string
  year: number | null
  kind: 'movie' | 'series'
  tmdbId: string | null
  tvdbId: string | null
  releaseAt: number
  releaseKind: string
  seasonNumber: number | null
  episodeNumber: number | null
  requestedBy: string | null
}

export interface UpcomingSummary {
  rows: number
  pruned: number
  requesters: number
  durationMs: number
  warnings: string[]
}

/** tmdb/tvdb id → requester name, for rows the calendars are about to produce. */
export function requesterIndex(requests: SeerrRequest[]): Map<string, string> {
  const index = new Map<string, string>()
  for (const req of requests) {
    if (req.status !== SEERR_REQUEST_STATUS.PENDING && req.status !== SEERR_REQUEST_STATUS.APPROVED) continue
    const name = JellyseerrConnector.requesterName(req)
    if (!name) continue
    if (req.media?.tmdbId) index.set(`tmdb:${req.media.tmdbId}`, name)
    if (req.media?.tvdbId) index.set(`tvdb:${req.media.tvdbId}`, name)
  }
  return index
}

const requesterFor = (index: Map<string, string>, tmdbId: string | null, tvdbId: string | null) =>
  (tmdbId ? index.get(`tmdb:${tmdbId}`) : undefined) ?? (tvdbId ? index.get(`tvdb:${tvdbId}`) : undefined) ?? null

/**
 * A movie carries up to three dates and the calendar returns it if *any* of
 * them lands in the window. The first one at or after `from` is the one a
 * subscriber cares about — a film in cinemas since spring is "coming" on its
 * digital date, not its premiere.
 */
function movieRelease(movie: RadarrMovie, from: number): { kind: string; at: number } | null {
  const dates = (
    [
      ['cinema', movie.inCinemas],
      ['digital', movie.digitalRelease],
      ['physical', movie.physicalRelease],
    ] as const
  )
    .map(([kind, raw]) => ({ kind, at: Date.parse(raw ?? '') }))
    .filter((d) => Number.isFinite(d.at))
    .sort((a, b) => a.at - b.at)

  return dates.find((d) => d.at >= from) ?? dates[dates.length - 1] ?? null
}

export function radarrRows(movies: RadarrMovie[], requesters: Map<string, string>, from: number): UpcomingRow[] {
  const rows: UpcomingRow[] = []
  for (const movie of movies) {
    // Already downloaded — it belongs in "New", not "Coming".
    if (movie.hasFile) continue
    const release = movieRelease(movie, from)
    if (!release) continue

    const tmdbId = movie.tmdbId ? String(movie.tmdbId) : null
    rows.push({
      source: 'radarr',
      sourceId: String(movie.id),
      title: movie.title,
      year: movie.year ?? null,
      kind: 'movie',
      tmdbId,
      tvdbId: null,
      releaseAt: release.at,
      releaseKind: release.kind,
      seasonNumber: null,
      episodeNumber: null,
      requestedBy: requesterFor(requesters, tmdbId, null),
    })
  }
  return rows
}

export function sonarrRows(episodes: SonarrEpisode[], requesters: Map<string, string>): UpcomingRow[] {
  const rows: UpcomingRow[] = []
  for (const ep of episodes) {
    if (ep.hasFile) continue
    const airsAt = Date.parse(ep.airDateUtc ?? '')
    // `includeSeries=true` supplies the title; without it there is nothing to print.
    if (!Number.isFinite(airsAt) || !ep.series?.title) continue

    const tmdbId = ep.series.tmdbId ? String(ep.series.tmdbId) : null
    const tvdbId = ep.series.tvdbId ? String(ep.series.tvdbId) : null
    rows.push({
      source: 'sonarr',
      sourceId: String(ep.id),
      title: ep.series.title,
      year: ep.series.year ?? null,
      kind: 'series',
      tmdbId,
      tvdbId,
      releaseAt: airsAt,
      releaseKind: 'air',
      seasonNumber: ep.seasonNumber,
      episodeNumber: ep.episodeNumber,
      requestedBy: requesterFor(requesters, tmdbId, tvdbId),
    })
  }
  return rows
}

export async function syncUpcoming(daysAhead = 90, now = Date.now()): Promise<UpcomingSummary> {
  return recordJobRun('sync:upcoming', async () => {
    const startedAt = Date.now()
    const warnings: string[] = []
    const from = new Date(now)
    const to = new Date(now + daysAhead * 86_400_000)

    let requesters = new Map<string, string>()
    const jellyseerr = connectors.get('jellyseerr')
    if (jellyseerr) {
      try {
        requesters = requesterIndex(await jellyseerr.requests({ take: 200 }))
      } catch (err) {
        warnings.push(`Jellyseerr requests unavailable (${(err as Error).message}); {{requestedBy}} will be empty.`)
      }
    }

    const rows: UpcomingRow[] = []
    const synced: string[] = []

    const radarr = connectors.get('radarr')
    if (radarr) {
      try {
        rows.push(...radarrRows(await radarr.calendar(from, to), requesters, now))
        synced.push('radarr')
      } catch (err) {
        warnings.push(`Radarr calendar failed: ${(err as Error).message}`)
      }
    }

    const sonarr = connectors.get('sonarr')
    if (sonarr) {
      try {
        rows.push(...sonarrRows(await sonarr.calendar(from, to), requesters))
        synced.push('sonarr')
      } catch (err) {
        warnings.push(`Sonarr calendar failed: ${(err as Error).message}`)
      }
    }

    if (synced.length === 0) warnings.push('Neither Radarr nor Sonarr is readable; Upcoming stays as it was.')

    let pruned = 0
    db.transaction((tx) => {
      for (const row of rows) {
        const values = { ...row, refreshedAt: now }
        tx.insert(schema.upcomingItems)
          .values({ id: randomUUID(), ...values })
          .onConflictDoUpdate({
            target: [schema.upcomingItems.source, schema.upcomingItems.sourceId],
            set: values,
          })
          .run()
      }

      // Only prune the sources that actually answered: a Sonarr outage must not
      // empty every TV row and silently turn the section into "nothing coming".
      if (synced.length > 0) {
        pruned = tx
          .delete(schema.upcomingItems)
          .where(and(inArray(schema.upcomingItems.source, synced), lt(schema.upcomingItems.refreshedAt, now)))
          .run().changes
      }
    })

    return { rows: rows.length, pruned, requesters: requesters.size, durationMs: Date.now() - startedAt, warnings }
  })
}
