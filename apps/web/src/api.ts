import { useCallback, useEffect, useState } from 'react'
import type {
  ConnectionKind,
  ConnectionPublic,
  DiscordTargetPublic,
  HealthReport,
  MediaItemWithStats,
  ProbeResult,
  SyncSummary,
} from '@newsletarr/shared'

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly issues?: unknown,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers },
  })
  if (res.status === 204) return undefined as T
  const text = await res.text()
  const body: unknown = text ? JSON.parse(text) : null
  if (!res.ok) {
    const err = body as { error?: string; issues?: unknown } | null
    throw new ApiError(err?.error ?? `${res.status} ${res.statusText}`, res.status, err?.issues)
  }
  return body as T
}

export interface ConnectionRow extends ConnectionPublic {
  meta: { label: string; secretLabel: string; needsBaseUrl: boolean; purpose: string }
  required: boolean
  configured: boolean
}

export const api = {
  health: () => call<HealthReport>('/api/health'),

  connections: () => call<ConnectionRow[]>('/api/connections'),
  saveConnection: (kind: ConnectionKind, body: unknown) =>
    call<ConnectionPublic>(`/api/connections/${kind}`, { method: 'PUT', body: JSON.stringify(body) }),
  testConnection: (kind: ConnectionKind, body?: unknown) =>
    call<ProbeResult>(`/api/connections/${kind}/test`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  deleteConnection: (kind: ConnectionKind) => call<void>(`/api/connections/${kind}`, { method: 'DELETE' }),

  targets: () => call<DiscordTargetPublic[]>('/api/discord/targets'),
  createTarget: (body: unknown) =>
    call<DiscordTargetPublic>('/api/discord/targets', { method: 'POST', body: JSON.stringify(body) }),
  testTarget: (id: string) => call<ProbeResult>(`/api/discord/targets/${id}/test`, { method: 'POST' }),
  helloTarget: (id: string) => call<{ messageId: string }>(`/api/discord/targets/${id}/hello`, { method: 'POST' }),
  deleteTarget: (id: string) => call<void>(`/api/discord/targets/${id}`, { method: 'DELETE' }),

  library: (params: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v))
    return call<{ items: MediaItemWithStats[]; total: number; limit: number; offset: number }>(
      `/api/library?${qs.toString()}`,
    )
  },
  syncStatus: () =>
    call<{ lastRun: { startedAt: number; finishedAt: number | null; ok: boolean | null; error: string | null } | null; itemCount: number }>(
      '/api/library/sync/status',
    ),
  sync: () => call<SyncSummary>('/api/library/sync', { method: 'POST' }),

  renderCollage: (body: {
    itemIds: string[]
    layout?: Record<string, unknown>
    badges?: Record<string, string>
  }) =>
    call<{
      url: string
      width: number
      height: number
      sizeBytes: number
      hash: string
      overflowCount: number
      missingPosters: string[]
      warnings: string[]
    }>('/api/render/collage', { method: 'POST', body: JSON.stringify(body) }),
}

/** Minimal data-fetching hook — enough for this app without pulling in a query library. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [loading, setLoading] = useState(true)

  const run = useCallback(() => {
    let cancelled = false
    setLoading(true)
    fn()
      .then((d) => {
        if (!cancelled) {
          setData(d)
          setError(null)
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e : new Error(String(e)))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)

  useEffect(run, [run])

  return { data, error, loading, reload: run }
}
