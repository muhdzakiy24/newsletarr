import { request } from './http.js'
import { timedProbe, type Connector, type ConnectorCredentials } from './types.js'
import type { ProbeResult } from '@newsletarr/shared'

/**
 * Jellyseerr (Overseerr fork) contributes the "people actually asked for this"
 * signal to Upcoming. It does not know release dates — that comes from the
 * *arr calendars — so the two are joined on tmdbId/tvdbId.
 */
export interface SeerrStatus {
  version?: string
  commitTag?: string
}

export interface SeerrRequest {
  id: number
  status: number
  type: 'movie' | 'tv'
  createdAt?: string
  requestedBy?: { id: number; displayName?: string; username?: string; jellyfinUsername?: string }
  media?: {
    tmdbId?: number
    tvdbId?: number
    status?: number
    mediaType?: string
  }
  seasons?: Array<{ seasonNumber: number }>
}

/** Overseerr/Jellyseerr request status codes. */
export const SEERR_REQUEST_STATUS = {
  PENDING: 1,
  APPROVED: 2,
  DECLINED: 3,
} as const

export class JellyseerrConnector implements Connector {
  readonly kind = 'jellyseerr' as const

  constructor(private readonly creds: ConnectorCredentials) {}

  private get headers(): Record<string, string> {
    return { 'X-Api-Key': this.creds.secret ?? '' }
  }

  async probe(): Promise<ProbeResult> {
    return timedProbe(async () => {
      const status = await request<SeerrStatus>(this.creds.baseUrl, '/api/v1/status', { headers: this.headers })
      if (!status?.version) throw new Error('Reachable, but /api/v1/status returned no version.')
      // /api/v1/status is unauthenticated on some builds, so confirm the key too.
      await request<unknown>(this.creds.baseUrl, '/api/v1/settings/about', { headers: this.headers, retries: 0 })
      return `Jellyseerr ${status.version}`
    })
  }

  /** Outstanding requests — pending and approved-but-unavailable. */
  async requests(opts: { take?: number; skip?: number } = {}): Promise<SeerrRequest[]> {
    const res = await request<{ results?: SeerrRequest[] }>(this.creds.baseUrl, '/api/v1/request', {
      headers: this.headers,
      query: { take: opts.take ?? 100, skip: opts.skip ?? 0, filter: 'all', sort: 'added' },
    })
    return res.results ?? []
  }

  static requesterName(req: SeerrRequest): string | null {
    const u = req.requestedBy
    return u?.displayName ?? u?.jellyfinUsername ?? u?.username ?? null
  }
}
