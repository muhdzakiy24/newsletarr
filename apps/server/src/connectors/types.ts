import type { ConnectionKind, ProbeResult } from '@newsletarr/shared'

export interface ConnectorCredentials {
  baseUrl: string
  secret: string | null
  extra: Record<string, unknown>
}

/**
 * Every connector implements `probe` so the Connections page can prove the
 * credential works before anything depends on it. Feature methods live on the
 * concrete classes; callers get them through the registry.
 */
export interface Connector {
  readonly kind: ConnectionKind
  probe(): Promise<ProbeResult>
}

export async function timedProbe(fn: () => Promise<string>): Promise<ProbeResult> {
  const started = performance.now()
  try {
    const detail = await fn()
    return { ok: true, detail, error: null, latencyMs: Math.round(performance.now() - started) }
  } catch (err) {
    return {
      ok: false,
      detail: null,
      error: err instanceof Error ? err.message : String(err),
      latencyMs: Math.round(performance.now() - started),
    }
  }
}
