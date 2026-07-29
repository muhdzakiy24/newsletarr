import { request, requestBinary } from './http.js'
import { timedProbe, type Connector, type ConnectorCredentials } from './types.js'
import type { ProbeResult } from '@newsletarr/shared'

const ITEM_FIELDS = [
  'DateCreated',
  'Overview',
  'Genres',
  'ProviderIds',
  'ParentId',
  'SortName',
  'OfficialRating',
  'CommunityRating',
  'MediaSources',
  'ChildCount',
  'RecursiveItemCount',
].join(',')

export interface JfSystemInfo {
  ServerName?: string
  Version?: string
  Id?: string
}

export interface JfUser {
  Id: string
  Name: string
  Policy?: { IsAdministrator?: boolean; IsDisabled?: boolean }
}

export interface JfVirtualFolder {
  Name: string
  ItemId: string
  CollectionType?: string
  Locations?: string[]
}

export interface JfItem {
  Id: string
  Name: string
  SortName?: string
  Type: string
  ParentId?: string
  SeriesId?: string
  SeriesName?: string
  ProductionYear?: number
  Overview?: string
  DateCreated?: string
  RunTimeTicks?: number
  OfficialRating?: string
  CommunityRating?: number
  Genres?: string[]
  IndexNumber?: number
  ParentIndexNumber?: number
  ChildCount?: number
  RecursiveItemCount?: number
  ProviderIds?: Record<string, string>
  ImageTags?: Record<string, string>
  UserData?: { IsFavorite?: boolean; PlayCount?: number; LastPlayedDate?: string; Played?: boolean }
  MediaSources?: Array<{ Size?: number }>
}

interface JfItemsResponse {
  Items: JfItem[]
  TotalRecordCount: number
}

export class JellyfinConnector implements Connector {
  readonly kind = 'jellyfin' as const

  constructor(private readonly creds: ConnectorCredentials) {}

  private get headers(): Record<string, string> {
    // Jellyfin accepts the API key either as this header or as ?api_key=.
    // The header keeps the key out of proxy access logs.
    return { Authorization: `MediaBrowser Token="${this.creds.secret ?? ''}"` }
  }

  async probe(): Promise<ProbeResult> {
    return timedProbe(async () => {
      const info = await request<JfSystemInfo>(this.creds.baseUrl, '/System/Info', { headers: this.headers })
      if (!info?.Version) throw new Error('Reachable, but /System/Info returned no version — check the API key.')
      return `Jellyfin ${info.Version}${info.ServerName ? ` (${info.ServerName})` : ''}`
    })
  }

  systemInfo(): Promise<JfSystemInfo> {
    return request<JfSystemInfo>(this.creds.baseUrl, '/System/Info', { headers: this.headers })
  }

  /**
   * A user context is needed for UserData (favorites, play counts). Prefers an
   * explicitly configured userId, else the first enabled administrator.
   * Returns null when the key lacks permission — sync still works, minus favorites.
   */
  async resolveUserId(): Promise<string | null> {
    const configured = this.creds.extra['userId']
    if (typeof configured === 'string' && configured) return configured
    try {
      const users = await request<JfUser[]>(this.creds.baseUrl, '/Users', { headers: this.headers })
      const admin = users.find((u) => u.Policy?.IsAdministrator && !u.Policy?.IsDisabled)
      return admin?.Id ?? users[0]?.Id ?? null
    } catch {
      return null
    }
  }

  libraries(): Promise<JfVirtualFolder[]> {
    return request<JfVirtualFolder[]>(this.creds.baseUrl, '/Library/VirtualFolders', { headers: this.headers })
  }

  /**
   * Pages through one library. `types` maps to Jellyfin's IncludeItemTypes; both
   * it and `parentId` are omitted from the query when empty, which is how box
   * sets (server-wide, not inside any library) and their members are listed.
   */
  async *iterateItems(opts: {
    parentId?: string
    types?: string[]
    userId?: string | null
    pageSize?: number
    signal?: AbortSignal
  }): AsyncGenerator<JfItem, void, void> {
    const pageSize = opts.pageSize ?? 200
    let startIndex = 0
    for (;;) {
      const page = await request<JfItemsResponse>(this.creds.baseUrl, '/Items', {
        headers: this.headers,
        signal: opts.signal,
        query: {
          ...(opts.parentId ? { ParentId: opts.parentId } : {}),
          Recursive: true,
          ...(opts.types?.length ? { IncludeItemTypes: opts.types.join(',') } : {}),
          Fields: ITEM_FIELDS,
          SortBy: 'DateCreated',
          SortOrder: 'Descending',
          EnableTotalRecordCount: true,
          StartIndex: startIndex,
          Limit: pageSize,
          ...(opts.userId ? { userId: opts.userId } : {}),
        },
      })
      const items = page.Items ?? []
      for (const item of items) yield item
      startIndex += items.length
      if (items.length === 0 || startIndex >= (page.TotalRecordCount ?? 0)) return
    }
  }

  /**
   * Jellyfin item id → the collection names it belongs to.
   *
   * There is no per-item "collections" field to ask for, so membership is only
   * knowable from the box-set side: list the BoxSets, then list each one's
   * children. `Recursive` on a box set also yields the seasons under a series it
   * contains, which is what lets a shielded show shield its seasons too.
   */
  async collectionMembers(userId?: string | null, signal?: AbortSignal): Promise<Map<string, string[]>> {
    const members = new Map<string, string[]>()
    for await (const set of this.iterateItems({ types: ['BoxSet'], userId, signal })) {
      for await (const item of this.iterateItems({ parentId: set.Id, userId, signal })) {
        const names = members.get(item.Id)
        if (names) names.push(set.Name)
        else members.set(item.Id, [set.Name])
      }
    }
    return members
  }

  /** Primary poster bytes. `tag` participates in the cache key so re-artworked items refresh. */
  posterUrl(itemId: string, tag: string | null, maxHeight = 600): string {
    const params = new URLSearchParams({ maxHeight: String(maxHeight), quality: '90' })
    if (tag) params.set('tag', tag)
    return `/Items/${itemId}/Images/Primary?${params.toString()}`
  }

  async fetchPoster(itemId: string, tag: string | null, maxHeight = 600) {
    return requestBinary(this.creds.baseUrl, this.posterUrl(itemId, tag, maxHeight), { headers: this.headers })
  }

  /**
   * Last-resort delete for items no *arr manages. Requires
   * "Allow media deletion" on the API key's user in Jellyfin.
   */
  async deleteItem(itemId: string): Promise<void> {
    await request<void>(this.creds.baseUrl, `/Items/${itemId}`, {
      method: 'DELETE',
      headers: this.headers,
      retries: 0,
    })
  }

  async refreshLibrary(): Promise<void> {
    await request<void>(this.creds.baseUrl, '/Library/Refresh', {
      method: 'POST',
      headers: this.headers,
      retries: 0,
    })
  }
}

export function ticksToMinutes(ticks: number | undefined): number | null {
  if (!ticks || ticks <= 0) return null
  return Math.round(ticks / 10_000_000 / 60)
}

export function sumMediaSourceSize(item: JfItem): number | null {
  if (!item.MediaSources?.length) return null
  const total = item.MediaSources.reduce((n, s) => n + (s.Size ?? 0), 0)
  return total > 0 ? total : null
}
