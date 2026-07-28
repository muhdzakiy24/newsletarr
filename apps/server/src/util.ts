import type { z } from 'zod'

/** Shared by the HTTP retry loop and the Discord rate-limit backoff. */
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * Parses a JSON column, falling back rather than throwing. Every `*_json` column
 * is written by this app, so a parse failure means the row was hand-edited or
 * corrupted — degrading to the fallback beats taking a route down.
 */
export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

/**
 * Validates a request body/query, throwing a 400 the Fastify error handler
 * already knows how to serialise (it reads `statusCode` and redacts the message).
 *
 * The first Zod issue goes into the message because it names the offending
 * field — the old shape returned the whole `issues` array alongside a generic
 * "Invalid input", and nothing on the client ever rendered it.
 */
export function parseOr400<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const parsed = schema.safeParse(data)
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]
  const where = issue?.path.length ? `${issue.path.join('.')}: ` : ''
  throw Object.assign(new Error(`Invalid input — ${where}${issue?.message ?? 'failed validation'}`), {
    statusCode: 400,
  })
}
