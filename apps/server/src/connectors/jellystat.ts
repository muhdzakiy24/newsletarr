import { request } from './http.js'
import { timedProbe, type Connector, type ConnectorCredentials } from './types.js'
import type { ProbeResult } from '@newsletarr/shared'

/**
 * Jellystat is the retention engine's real input: unlike Jellyfin's UserData
 * (per-user, reset-prone, no history) it keeps a durable playback log, which is
 * what "nobody has watched this in 90 days" actually requires.
 *
 * NOTE ON ENDPOINTS: Jellystat's API surface has shifted between releases and
 * is only lightly documented. Rather than hard-coding one guess, `probe()`
 * walks a candidate list and records which path answered; the winner is cached
 * in the connection's `extra.probePath`. `PATHS` below is the single place to
 * correct once verified against your instance — see /api/jellystat/raw for
 * poking at it from the UI.
 */
const PROBE_CANDIDATES = [
  '/api/getLibraryMetrics',
  '/api/getLibraries',
  '/stats/getLibraryOverview',
  '/api/getConfig',
] as const

const PATHS = {
  /** Expected to return per-library item lists including play counts. */
  libraryItemsWithStats: '/api/getLibraryItemsWithStats',
  /** Expected to accept { itemId } and return that item's playback history. */
  itemHistory: '/api/getItemHistory',
  /** Expected to return recent playback activity, newest first. */
  playbackActivity: '/api/getPlaybackActivity',
} as const

export interface JsPlaybackRow {
  /** Jellyfin item id. Jellystat has used both spellings across versions. */
  NowPlayingItemId?: string
  EpisodeId?: string
  ItemId?: string
  ItemName?: string
  UserId?: string
  UserName?: string
  ActivityDateInserted?: string
  PlaybackDuration?: number | string
}

/** Aggregated view the retention engine consumes, independent of wire shape. */
export interface PlaybackAggregate {
  jellyfinId: string
  playsTotal: number
  plays30d: number
  plays90d: number
  uniqueUsers90d: number
  lastPlayedAt: number | null
}

export class JellystatConnector implements Connector {
  readonly kind = 'jellystat' as const

  constructor(private readonly creds: ConnectorCredentials) {}

  private get headers(): Record<string, string> {
    return { 'x-api-token': this.creds.secret ?? '' }
  }

  async probe(): Promise<ProbeResult> {
    return timedProbe(async () => {
      const configured = this.creds.extra['probePath']
      const candidates =
        typeof configured === 'string' && configured ? [configured, ...PROBE_CANDIDATES] : PROBE_CANDIDATES

      const errors: string[] = []
      for (const path of candidates) {
        try {
          await request<unknown>(this.creds.baseUrl, path, { headers: this.headers, retries: 0, timeoutMs: 8000 })
          return `Jellystat reachable (answered on ${path})`
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          // A 401/403 means we found Jellystat but the token is wrong — stop here,
          // that is far more useful than continuing down the candidate list.
          if (/\b401\b|\b403\b/.test(msg)) throw new Error(`Jellystat rejected the API token (${path})`)
          errors.push(`${path}: ${msg.split('\n')[0]}`)
        }
      }
      throw new Error(
        `No known Jellystat endpoint answered. Tried:\n${errors.map((e) => `  · ${e}`).join('\n')}\n` +
          `If your Jellystat version uses a different path, set extra.probePath on this connection.`,
      )
    })
  }

  /** Escape hatch for confirming this instance's real API shape from the UI. */
  raw<T>(path: string, body?: unknown): Promise<T> {
    return request<T>(this.creds.baseUrl, path, {
      headers: this.headers,
      ...(body !== undefined ? { method: 'POST', body } : {}),
      retries: 0,
    })
  }

  /**
   * Pulls recent playback activity and folds it into per-item aggregates.
   * Tolerates the several key spellings Jellystat has used for the item id.
   */
  async playbackAggregates(sinceDays = 90, now = Date.now()): Promise<Map<string, PlaybackAggregate>> {
    const rows = await this.raw<JsPlaybackRow[] | { results?: JsPlaybackRow[] }>(PATHS.playbackActivity, {
      days: sinceDays,
    })
    const list = Array.isArray(rows) ? rows : (rows?.results ?? [])

    const out = new Map<string, PlaybackAggregate>()
    const cutoff30 = now - 30 * 86_400_000
    const cutoff90 = now - sinceDays * 86_400_000
    const users = new Map<string, Set<string>>()

    for (const row of list) {
      const id = row.NowPlayingItemId ?? row.EpisodeId ?? row.ItemId
      if (!id) continue
      const at = row.ActivityDateInserted ? Date.parse(row.ActivityDateInserted) : NaN
      const ts = Number.isNaN(at) ? null : at

      const agg =
        out.get(id) ??
        ({ jellyfinId: id, playsTotal: 0, plays30d: 0, plays90d: 0, uniqueUsers90d: 0, lastPlayedAt: null } satisfies PlaybackAggregate)

      agg.playsTotal += 1
      if (ts !== null) {
        if (ts >= cutoff30) agg.plays30d += 1
        if (ts >= cutoff90) agg.plays90d += 1
        if (agg.lastPlayedAt === null || ts > agg.lastPlayedAt) agg.lastPlayedAt = ts
        if (ts >= cutoff90 && row.UserId) {
          const set = users.get(id) ?? new Set<string>()
          set.add(row.UserId)
          users.set(id, set)
        }
      }
      out.set(id, agg)
    }

    for (const [id, set] of users) {
      const agg = out.get(id)
      if (agg) agg.uniqueUsers90d = set.size
    }
    return out
  }
}
