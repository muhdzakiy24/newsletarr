import { redact } from '../crypto/secrets.js'

export class UpstreamError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: string,
  ) {
    super(message)
    this.name = 'UpstreamError'
  }
}

export interface RequestOptions {
  method?: string
  headers?: Record<string, string>
  query?: Record<string, string | number | boolean | undefined | null>
  body?: unknown
  timeoutMs?: number
  /** Retries on network errors, 429 and 5xx. GETs default to 2, writes to 0. */
  retries?: number
  signal?: AbortSignal
}

/** Joins a user-supplied base URL with a path, tolerating trailing slashes and subpaths. */
export function joinUrl(baseUrl: string, path: string, query?: RequestOptions['query']): string {
  const base = baseUrl.replace(/\/+$/, '')
  const rel = path.startsWith('/') ? path : `/${path}`
  const url = new URL(base + rel)
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v))
  }
  return url.toString()
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export async function request<T>(baseUrl: string, path: string, opts: RequestOptions = {}): Promise<T> {
  const method = opts.method ?? 'GET'
  const timeoutMs = opts.timeoutMs ?? 15_000
  const maxRetries = opts.retries ?? (method === 'GET' ? 2 : 0)
  const url = joinUrl(baseUrl, path, opts.query)

  let lastErr: unknown
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const timer = AbortSignal.timeout(timeoutMs)
    const signal = opts.signal ? AbortSignal.any([timer, opts.signal]) : timer
    try {
      const res = await fetch(url, {
        method,
        signal,
        headers: {
          Accept: 'application/json',
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...opts.headers,
        },
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      })

      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('retry-after') ?? '1')
        if (attempt < maxRetries) {
          await sleep(Math.min(retryAfter * 1000 || 1000, 10_000))
          continue
        }
      }

      if (!res.ok) {
        const text = await res.text().catch(() => '')
        const err = new UpstreamError(
          `${method} ${redact(url)} → ${res.status} ${res.statusText}`,
          res.status,
          text.slice(0, 500),
        )
        // 4xx (other than 429) are our fault — bad key, bad path. Do not retry.
        if (res.status < 500 || attempt >= maxRetries) throw err
        lastErr = err
      } else {
        if (res.status === 204) return undefined as T
        const text = await res.text()
        if (!text) return undefined as T
        const ct = res.headers.get('content-type') ?? ''
        if (!ct.includes('json')) {
          throw new UpstreamError(
            `${redact(url)} returned ${ct || 'no content-type'} instead of JSON — ` +
              `is the base URL pointing at the right service (and not a reverse-proxy login page)?`,
            res.status,
            text.slice(0, 200),
          )
        }
        return JSON.parse(text) as T
      }
    } catch (err) {
      if (err instanceof UpstreamError && err.status && err.status < 500 && err.status !== 429) throw err
      lastErr = err
      if (attempt >= maxRetries) break
    }
    await sleep(250 * 2 ** attempt)
  }

  if (lastErr instanceof Error) {
    if (lastErr.name === 'TimeoutError' || lastErr.name === 'AbortError') {
      throw new UpstreamError(`${method} ${redact(url)} timed out after ${timeoutMs}ms`)
    }
    throw lastErr instanceof UpstreamError ? lastErr : new UpstreamError(`${redact(url)}: ${lastErr.message}`)
  }
  throw new UpstreamError(`${redact(url)}: request failed`)
}

/** Fetches binary content (posters). Returns null on 404 rather than throwing. */
export async function requestBinary(
  baseUrl: string,
  path: string,
  opts: RequestOptions = {},
): Promise<{ buffer: Buffer; contentType: string } | null> {
  const url = joinUrl(baseUrl, path, opts.query)
  const res = await fetch(url, {
    method: 'GET',
    headers: opts.headers,
    signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
  })
  if (res.status === 404) return null
  if (!res.ok) throw new UpstreamError(`GET ${redact(url)} → ${res.status}`, res.status)
  return {
    buffer: Buffer.from(await res.arrayBuffer()),
    contentType: res.headers.get('content-type') ?? 'application/octet-stream',
  }
}
