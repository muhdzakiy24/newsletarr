import type { ProbeResult } from '@newsletarr/shared'
import { redact } from '../crypto/secrets.js'
import type {
  DiscordPublisher,
  OutboundMessage,
  PublishTarget,
  WebhookIdentity,
} from './publisher.js'

const WEBHOOK_RE = /^https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/(\d+)\/([\w-]+)$/

/** The only two body shapes this publisher sends: JSON, or multipart with collages. */
type OutboundBody = string | FormData

export class DiscordApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: unknown,
  ) {
    super(message)
    this.name = 'DiscordApiError'
  }
}

export function parseWebhookUrl(url: string): { id: string; token: string } {
  const m = WEBHOOK_RE.exec(url.trim())
  if (!m) {
    throw new Error(
      'Not a valid Discord webhook URL. Expected https://discord.com/api/webhooks/<id>/<token> — ' +
        'copy it from Channel Settings → Integrations → Webhooks.',
    )
  }
  return { id: m[1] as string, token: m[2] as string }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * Webhook-based publisher. Chosen over a gateway bot because newsletters are
 * outbound-only: no intents, no persistent connection, no uptime requirement —
 * and webhooks can still PATCH their own past messages, which is what makes
 * "New this month" growable in place.
 */
export class WebhookPublisher implements DiscordPublisher {
  readonly supportsComponents = false

  /** Serialises requests per webhook id; Discord's per-webhook bucket is narrow. */
  private readonly queues = new Map<string, Promise<unknown>>()

  private enqueue<T>(webhookId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(webhookId) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    this.queues.set(
      webhookId,
      next.catch(() => {}),
    )
    return next
  }

  private async call(
    url: string,
    init: RequestInit,
    webhookId: string,
    attempt = 0,
  ): Promise<Response> {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) })

    if (res.status === 429 && attempt < 4) {
      let waitMs = 1000
      try {
        const body = (await res.clone().json()) as { retry_after?: number }
        if (typeof body.retry_after === 'number') waitMs = Math.ceil(body.retry_after * 1000)
      } catch {
        const header = res.headers.get('retry-after')
        if (header) waitMs = Math.ceil(Number(header) * 1000)
      }
      await sleep(Math.min(waitMs + 150, 30_000))
      return this.call(url, init, webhookId, attempt + 1)
    }

    if (res.status >= 500 && attempt < 3) {
      await sleep(500 * 2 ** attempt)
      return this.call(url, init, webhookId, attempt + 1)
    }

    if (!res.ok) {
      let body: unknown
      const text = await res.text().catch(() => '')
      try {
        body = JSON.parse(text)
      } catch {
        body = text
      }
      throw new DiscordApiError(
        `Discord returned ${res.status} for ${redact(url)}: ${typeof body === 'string' ? body.slice(0, 300) : JSON.stringify(body).slice(0, 300)}`,
        res.status,
        body,
      )
    }
    return res
  }

  /**
   * Builds the request body. Collages ride along as multipart attachments and
   * are referenced as `attachment://filename` — embedding a Jellyfin URL
   * directly would render blank for anyone whose server is not publicly
   * reachable by Discord's CDN.
   */
  private buildBody(message: OutboundMessage): OutboundBody {
    const payload: Record<string, unknown> = {
      embeds: message.embeds,
      // Newsletters never need to ping anyone.
      allowed_mentions: { parse: [] },
    }
    if (message.content) payload['content'] = message.content
    if (message.username) payload['username'] = message.username
    if (message.avatarUrl) payload['avatar_url'] = message.avatarUrl

    const files = message.attachments ?? []
    if (files.length === 0) {
      return JSON.stringify(payload)
    }

    payload['attachments'] = files.map((f, i) => ({ id: i, filename: f.filename }))
    const form = new FormData()
    form.set('payload_json', JSON.stringify(payload))
    files.forEach((f, i) => {
      form.set(`files[${i}]`, new Blob([new Uint8Array(f.buffer)], { type: f.contentType }), f.filename)
    })
    return form
  }

  private headersFor(body: OutboundBody): Record<string, string> {
    // FormData must set its own boundary-bearing Content-Type.
    return body instanceof FormData ? {} : { 'Content-Type': 'application/json' }
  }

  async identify(target: PublishTarget): Promise<WebhookIdentity> {
    const { id, token } = parseWebhookUrl(target.webhookUrl)
    const res = await this.enqueue(id, () =>
      this.call(`https://discord.com/api/v10/webhooks/${id}/${token}`, { method: 'GET' }, id),
    )
    const body = (await res.json()) as { id: string; name?: string; channel_id?: string; guild_id?: string }
    return {
      id: body.id,
      name: body.name ?? null,
      channelId: body.channel_id ?? null,
      guildId: body.guild_id ?? null,
    }
  }

  async verify(target: PublishTarget): Promise<ProbeResult> {
    const started = performance.now()
    try {
      const identity = await this.identify(target)
      return {
        ok: true,
        detail: `Webhook "${identity.name ?? identity.id}" → channel ${identity.channelId ?? 'unknown'}${
          target.threadId ? ` (thread ${target.threadId})` : ''
        }`,
        error: null,
        latencyMs: Math.round(performance.now() - started),
      }
    } catch (err) {
      const error =
        err instanceof DiscordApiError && err.status === 404
          ? 'Discord does not recognise this webhook — it may have been deleted in the channel settings.'
          : err instanceof Error
            ? err.message
            : String(err)
      return { ok: false, detail: null, error, latencyMs: Math.round(performance.now() - started) }
    }
  }

  async send(target: PublishTarget, message: OutboundMessage): Promise<{ messageId: string }> {
    const { id, token } = parseWebhookUrl(target.webhookUrl)
    const url = new URL(`https://discord.com/api/v10/webhooks/${id}/${token}`)
    // wait=true makes Discord return the created message, which is the only way
    // to learn the message id we need for later edits.
    url.searchParams.set('wait', 'true')
    if (target.threadId) url.searchParams.set('thread_id', target.threadId)

    const body = this.buildBody(message)
    const res = await this.enqueue(id, () =>
      this.call(url.toString(), { method: 'POST', body, headers: this.headersFor(body) }, id),
    )
    const created = (await res.json()) as { id: string }
    return { messageId: created.id }
  }

  async edit(target: PublishTarget, messageId: string, message: OutboundMessage): Promise<void> {
    const { id, token } = parseWebhookUrl(target.webhookUrl)
    const url = new URL(`https://discord.com/api/v10/webhooks/${id}/${token}/messages/${messageId}`)
    if (target.threadId) url.searchParams.set('thread_id', target.threadId)

    const body = this.buildBody(message)
    await this.enqueue(id, () =>
      this.call(url.toString(), { method: 'PATCH', body, headers: this.headersFor(body) }, id),
    )
  }

  async delete(target: PublishTarget, messageId: string): Promise<void> {
    const { id, token } = parseWebhookUrl(target.webhookUrl)
    const url = new URL(`https://discord.com/api/v10/webhooks/${id}/${token}/messages/${messageId}`)
    if (target.threadId) url.searchParams.set('thread_id', target.threadId)
    await this.enqueue(id, () => this.call(url.toString(), { method: 'DELETE' }, id))
  }
}

export const publisher: DiscordPublisher = new WebhookPublisher()
