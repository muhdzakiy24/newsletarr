import { request, requestBinary } from './http.js'
import { timedProbe, type Connector, type ConnectorCredentials } from './types.js'
import type { ProbeResult } from '@newsletarr/shared'

const TMDB_API = 'https://api.themoviedb.org'
const TMDB_IMAGES = 'https://image.tmdb.org'

/**
 * Optional. Supplies cleaner posters than Jellyfin's local artwork, which
 * matters when ten of them sit side by side in a collage.
 */
export class TmdbConnector implements Connector {
  readonly kind = 'tmdb' as const

  constructor(private readonly creds: ConnectorCredentials) {}

  /** v4 read tokens are JWTs and go in the Authorization header; v3 keys go in the query. */
  private get isV4(): boolean {
    return (this.creds.secret ?? '').split('.').length === 3
  }

  private get headers(): Record<string, string> {
    return this.isV4 ? { Authorization: `Bearer ${this.creds.secret}` } : {}
  }

  private get authQuery(): Record<string, string> {
    return this.isV4 ? {} : { api_key: this.creds.secret ?? '' }
  }

  async probe(): Promise<ProbeResult> {
    return timedProbe(async () => {
      const cfg = await request<{ images?: { secure_base_url?: string } }>(TMDB_API, '/3/configuration', {
        headers: this.headers,
        query: this.authQuery,
      })
      if (!cfg?.images?.secure_base_url) throw new Error('TMDB responded but without image configuration.')
      return `TMDB reachable (${this.isV4 ? 'v4 token' : 'v3 key'})`
    })
  }

  async posterPath(kind: 'movie' | 'tv', tmdbId: string): Promise<string | null> {
    const res = await request<{ poster_path?: string | null }>(TMDB_API, `/3/${kind}/${tmdbId}`, {
      headers: this.headers,
      query: this.authQuery,
    })
    return res.poster_path ?? null
  }

  /** w500 is a good match for a 300px collage cell without wasting bandwidth. */
  async fetchPoster(posterPath: string, size = 'w500') {
    return requestBinary(TMDB_IMAGES, `/t/p/${size}${posterPath}`, { timeoutMs: 20_000 })
  }
}
