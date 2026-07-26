import { z } from 'zod'

/**
 * Every upstream service is a connector. Only Jellyfin is required — the rest
 * degrade gracefully:
 *   jellystat  -> falls back to Jellyfin UserData (per-user, lossy, no history)
 *   jellyseerr -> "Upcoming" loses the "people asked for this" signal
 *   radarr     -> movie release dates + gated delete execution unavailable
 *   sonarr     -> episode air dates + gated delete execution unavailable
 *   tmdb       -> posters fall back to Jellyfin's own artwork
 */
export const ConnectionKind = z.enum([
  'jellyfin',
  'jellystat',
  'jellyseerr',
  'radarr',
  'sonarr',
  'tmdb',
])
export type ConnectionKind = z.infer<typeof ConnectionKind>

export const REQUIRED_CONNECTIONS: readonly ConnectionKind[] = ['jellyfin']

export const CONNECTION_META: Record<
  ConnectionKind,
  { label: string; secretLabel: string; needsBaseUrl: boolean; purpose: string }
> = {
  jellyfin: {
    label: 'Jellyfin',
    secretLabel: 'API key',
    needsBaseUrl: true,
    purpose: 'Library contents, added dates, artwork. Source of "New this month".',
  },
  jellystat: {
    label: 'Jellystat',
    secretLabel: 'API token',
    needsBaseUrl: true,
    purpose: 'Persistent playback history. Drives retention rules ("nobody watched this").',
  },
  jellyseerr: {
    label: 'Jellyseerr',
    secretLabel: 'API key',
    needsBaseUrl: true,
    purpose: 'Outstanding requests, so "Upcoming" reflects what people actually asked for.',
  },
  radarr: {
    label: 'Radarr',
    secretLabel: 'API key',
    needsBaseUrl: true,
    purpose: 'Movie release dates for "Upcoming", and gated delete execution.',
  },
  sonarr: {
    label: 'Sonarr',
    secretLabel: 'API key',
    needsBaseUrl: true,
    purpose: 'Episode air dates for "Upcoming", and gated delete execution.',
  },
  tmdb: {
    label: 'TMDB',
    secretLabel: 'API read access token (v4) or API key (v3)',
    needsBaseUrl: false,
    purpose: 'Higher quality posters and backdrops for collages.',
  },
}

/** Payload for creating/updating a connection. Omitting `secret` keeps the stored one. */
export const ConnectionInput = z.object({
  label: z.string().max(80).nullish(),
  baseUrl: z.string().max(500).default(''),
  secret: z.string().min(1).max(2000).optional(),
  enabled: z.boolean().default(true),
  extra: z.record(z.string(), z.unknown()).default({}),
})
export type ConnectionInput = z.infer<typeof ConnectionInput>

/** What the API returns — never includes the decrypted secret. */
export const ConnectionPublic = z.object({
  kind: ConnectionKind,
  label: z.string().nullable(),
  baseUrl: z.string(),
  hasSecret: z.boolean(),
  enabled: z.boolean(),
  extra: z.record(z.string(), z.unknown()),
  lastCheckAt: z.number().nullable(),
  lastCheckOk: z.boolean().nullable(),
  lastCheckError: z.string().nullable(),
  lastCheckDetail: z.string().nullable(),
})
export type ConnectionPublic = z.infer<typeof ConnectionPublic>

export const ProbeResult = z.object({
  ok: z.boolean(),
  /** Human-readable proof of life, e.g. "Jellyfin 10.10.3 (media-server)". */
  detail: z.string().nullable().default(null),
  error: z.string().nullable().default(null),
  latencyMs: z.number(),
})
export type ProbeResult = z.infer<typeof ProbeResult>

export const HealthReport = z.object({
  ok: z.boolean(),
  version: z.string(),
  uptimeSec: z.number(),
  timezone: z.string(),
  deleteDryRun: z.boolean(),
  connections: z.array(
    z.object({
      kind: ConnectionKind,
      configured: z.boolean(),
      enabled: z.boolean(),
      ok: z.boolean().nullable(),
      required: z.boolean(),
    }),
  ),
})
export type HealthReport = z.infer<typeof HealthReport>
