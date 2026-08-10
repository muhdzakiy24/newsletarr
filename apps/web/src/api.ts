import { useCallback, useEffect, useState } from 'react'
import type {
  AuthState,
  Cadence,
  ConnectionKind,
  ConnectionPublic,
  DiscordTargetInput,
  DiscordTargetPublic,
  ExecutionPlanEntry,
  HealthReport,
  LibraryResponse,
  ProbeResult,
  Removal,
  RemovalState,
  RenderedIssue,
  ResolvedPeriod,
  RetentionRule,
  RetentionRuleInput,
  SectionKind,
  SyncSummary,
  Template,
  TemplateConfig,
} from '@newsletarr/shared'

/** A queue row: the removal plus enough of the item to read it. */
export interface RemovalRow extends Removal {
  title: string
  kind: string | null
  year: number | null
  sizeBytes: number | null
  libraryName: string | null
  snoozedUntil: number | null
}

export type { RemovalState }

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

/**
 * Fired when any call comes back 401, so a session that expires or is revoked
 * mid-use drops straight to the login screen instead of leaving the UI showing
 * stale data behind a wall of failed requests.
 */
export const UNAUTHENTICATED_EVENT = 'newsletarr:unauthenticated'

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
    // The auth endpoints answer 401 as a normal outcome — re-broadcasting those
    // would put the app into a redirect loop on a wrong password.
    if (res.status === 401 && !path.startsWith('/api/auth/') && !path.startsWith('/api/setup/')) {
      window.dispatchEvent(new Event(UNAUTHENTICATED_EVENT))
    }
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

  authState: () => call<AuthState>('/api/auth/state'),
  login: (username: string, password: string) =>
    call<AuthState>('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  logout: () => call<AuthState>('/api/auth/logout', { method: 'POST' }),
  createAdmin: (username: string, password: string) =>
    call<AuthState>('/api/setup/admin', { method: 'POST', body: JSON.stringify({ username, password }) }),
  completeSetup: () => call<AuthState>('/api/setup/complete', { method: 'POST' }),
  changePassword: (currentPassword: string, newPassword: string) =>
    call<{ ok: boolean; sessionsRevoked: number }>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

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
  /** Any subset of DiscordTargetInput — this is how the schedule is saved. */
  updateTarget: (id: string, body: Partial<DiscordTargetInput>) =>
    call<DiscordTargetPublic>(`/api/discord/targets/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  testTarget: (id: string) => call<ProbeResult>(`/api/discord/targets/${id}/test`, { method: 'POST' }),
  helloTarget: (id: string) => call<{ messageId: string }>(`/api/discord/targets/${id}/hello`, { method: 'POST' }),
  deleteTarget: (id: string) => call<void>(`/api/discord/targets/${id}`, { method: 'DELETE' }),

  library: (params: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v))
    return call<LibraryResponse>(`/api/library?${qs.toString()}`)
  },
  syncStatus: () =>
    call<{ lastRun: { startedAt: number; finishedAt: number | null; ok: boolean | null; error: string | null } | null; itemCount: number }>(
      '/api/library/sync/status',
    ),
  sync: () => call<SyncSummary>('/api/library/sync', { method: 'POST' }),
  /**
   * Library buckets, derived from cached items — so an empty library never appears,
   * `libraryId` can be null, and nothing here says whether a library is film or TV.
   */
  libraries: () =>
    call<Array<{ libraryId: string | null; libraryName: string | null; count: number }>>(
      '/api/library/libraries',
    ),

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

  templates: () => call<Template[]>('/api/templates'),
  saveTemplate: (id: string, body: { name?: string; enabled?: boolean; config?: TemplateConfig }) =>
    call<{ template: Template; warnings: string[] }>(`/api/templates/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  period: (cadence: Cadence, anchor?: number) =>
    call<ResolvedPeriod>(`/api/newsletter/period?cadence=${cadence}${anchor ? `&anchor=${anchor}` : ''}`),
  previewIssue: (body: { cadence: Cadence; anchor?: number; sections: SectionKind[] }) =>
    call<RenderedIssue>('/api/newsletter/preview', { method: 'POST', body: JSON.stringify(body) }),
  sendIssue: (body: {
    cadence: Cadence
    anchor?: number
    sections: SectionKind[]
    targetId: string
    mode?: 'create' | 'update'
  }) =>
    call<{
      issueId: string
      period: string
      periodLabel: string
      messageIds: string[]
      updated: boolean
      warnings: string[]
    }>('/api/newsletter/send', { method: 'POST', body: JSON.stringify(body) }),
  retentionRules: () => call<RetentionRule[]>('/api/retention/rules'),
  saveRetentionRule: (id: string, body: RetentionRuleInput) =>
    call<RetentionRule>(`/api/retention/rules/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  createRetentionRule: (body: RetentionRuleInput) =>
    call<RetentionRule>('/api/retention/rules', { method: 'POST', body: JSON.stringify(body) }),
  deleteRetentionRule: (id: string) => call<void>(`/api/retention/rules/${id}`, { method: 'DELETE' }),
  syncPlayStats: () =>
    call<{ items: number; withPlays: number; durationMs: number; warnings: string[] }>(
      '/api/retention/sync-stats',
      { method: 'POST' },
    ),
  scanRetention: () =>
    call<{ evaluated: number; rulesRun: number; created: number; protectedCount: number; warnings: string[] }>(
      '/api/retention/scan',
      { method: 'POST' },
    ),
  removals: (params: Record<string, string | number | undefined> = {}) => {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v))
    return call<{ items: RemovalRow[]; limit: number; offset: number }>(`/api/removals?${qs.toString()}`)
  },
  nominateRemoval: (body: { mediaItemId: string; reason?: string }) =>
    call<RemovalRow>('/api/removals', { method: 'POST', body: JSON.stringify(body) }),
  approveRemoval: (id: string, body: { graceDays?: number; removeAfter?: number; note?: string }) =>
    call<RemovalRow>(`/api/removals/${id}/approve`, { method: 'POST', body: JSON.stringify(body) }),
  spareRemoval: (id: string, body: { days?: number } = {}) =>
    call<RemovalRow>(`/api/removals/${id}/spare`, { method: 'POST', body: JSON.stringify(body) }),
  retryRemoval: (id: string) => call<RemovalRow>(`/api/removals/${id}/retry`, { method: 'POST' }),
  retentionPlan: () =>
    call<{ dryRun: boolean; entries: ExecutionPlanEntry[] }>('/api/retention/plan'),
  executeRemovals: (ids?: string[]) =>
    call<{
      dryRun: boolean
      executed: number
      skipped: number
      failed: number
      freedBytes: number
      entries: ExecutionPlanEntry[]
    }>('/api/retention/execute', { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) }),

  issues: () =>
    call<
      Array<{
        id: string
        period: string
        cadence: Cadence
        state: string
        targetLabel: string
        publishedAt: number | null
        error: string | null
        createdAt: number
        sections: Array<{ section: SectionKind; count: number }>
      }>
    >('/api/issues'),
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
