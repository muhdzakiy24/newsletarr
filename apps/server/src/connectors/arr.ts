import { request } from './http.js'
import { timedProbe, type Connector, type ConnectorCredentials } from './types.js'
import type { ProbeResult } from '@newsletarr/shared'

interface ArrStatus {
  version?: string
  appName?: string
  instanceName?: string
}

/** Radarr and Sonarr share the *arr v3 API conventions, so share the plumbing. */
abstract class ArrConnector {
  abstract readonly kind: 'radarr' | 'sonarr'
  protected abstract readonly appLabel: string

  constructor(protected readonly creds: ConnectorCredentials) {}

  protected get headers(): Record<string, string> {
    return { 'X-Api-Key': this.creds.secret ?? '' }
  }

  async probe(): Promise<ProbeResult> {
    return timedProbe(async () => {
      const status = await request<ArrStatus>(this.creds.baseUrl, '/api/v3/system/status', {
        headers: this.headers,
      })
      if (!status?.version) throw new Error(`Reachable, but /api/v3/system/status returned no version.`)
      const name = status.instanceName ?? status.appName ?? this.appLabel
      return `${name} ${status.version}`
    })
  }

  protected calendarRange(from: Date, to: Date) {
    return { start: from.toISOString(), end: to.toISOString() }
  }
}

export interface RadarrMovie {
  id: number
  title: string
  year?: number
  tmdbId?: number
  imdbId?: string
  hasFile?: boolean
  sizeOnDisk?: number
  monitored?: boolean
  inCinemas?: string
  physicalRelease?: string
  digitalRelease?: string
  images?: Array<{ coverType: string; remoteUrl?: string; url?: string }>
}

export class RadarrConnector extends ArrConnector implements Connector {
  readonly kind = 'radarr' as const
  protected readonly appLabel = 'Radarr'

  /** Upcoming movie releases (cinema/digital/physical) in the window. */
  calendar(from: Date, to: Date): Promise<RadarrMovie[]> {
    return request<RadarrMovie[]>(this.creds.baseUrl, '/api/v3/calendar', {
      headers: this.headers,
      query: { ...this.calendarRange(from, to), unmonitored: false },
    })
  }

  async findByTmdbId(tmdbId: string): Promise<RadarrMovie | null> {
    const results = await request<RadarrMovie[]>(this.creds.baseUrl, '/api/v3/movie', {
      headers: this.headers,
      query: { tmdbId },
    })
    return results[0] ?? null
  }

  /**
   * Deletes the movie and its files. `addImportExclusion` stops an import list
   * from silently re-adding what was just announced as leaving.
   */
  async deleteMovie(id: number, opts: { deleteFiles: boolean; addExclusion: boolean }): Promise<void> {
    await request<void>(this.creds.baseUrl, `/api/v3/movie/${id}`, {
      method: 'DELETE',
      headers: this.headers,
      retries: 0,
      query: { deleteFiles: opts.deleteFiles, addImportExclusion: opts.addExclusion },
    })
  }
}

export interface SonarrEpisode {
  id: number
  seriesId: number
  seasonNumber: number
  episodeNumber: number
  title?: string
  airDateUtc?: string
  hasFile?: boolean
  monitored?: boolean
  series?: { title: string; year?: number; tvdbId?: number; tmdbId?: number; images?: Array<{ coverType: string; remoteUrl?: string }> }
}

export interface SonarrSeries {
  id: number
  title: string
  year?: number
  tvdbId?: number
  tmdbId?: number
  statistics?: { sizeOnDisk?: number; episodeFileCount?: number }
}

export class SonarrConnector extends ArrConnector implements Connector {
  readonly kind = 'sonarr' as const
  protected readonly appLabel = 'Sonarr'

  /** Upcoming episode air dates — the best available source for "Upcoming" TV. */
  calendar(from: Date, to: Date): Promise<SonarrEpisode[]> {
    return request<SonarrEpisode[]>(this.creds.baseUrl, '/api/v3/calendar', {
      headers: this.headers,
      query: { ...this.calendarRange(from, to), unmonitored: false, includeSeries: true },
    })
  }

  async findByTvdbId(tvdbId: string): Promise<SonarrSeries | null> {
    const results = await request<SonarrSeries[]>(this.creds.baseUrl, '/api/v3/series', {
      headers: this.headers,
      query: { tvdbId },
    })
    return results[0] ?? null
  }

  async deleteSeries(id: number, opts: { deleteFiles: boolean; addExclusion: boolean }): Promise<void> {
    await request<void>(this.creds.baseUrl, `/api/v3/series/${id}`, {
      method: 'DELETE',
      headers: this.headers,
      retries: 0,
      query: { deleteFiles: opts.deleteFiles, addImportListExclusion: opts.addExclusion },
    })
  }
}
