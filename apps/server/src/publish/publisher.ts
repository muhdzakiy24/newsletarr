import type { DiscordEmbed, ProbeResult } from '@newsletarr/shared'

export interface OutboundAttachment {
  filename: string
  contentType: string
  buffer: Buffer
}

export interface OutboundMessage {
  content?: string
  embeds: DiscordEmbed[]
  attachments?: OutboundAttachment[]
  username?: string | null
  avatarUrl?: string | null
}

export interface PublishTarget {
  /** Full webhook URL, already decrypted. */
  webhookUrl: string
  threadId?: string | null
}

export interface WebhookIdentity {
  id: string
  name: string | null
  channelId: string | null
  guildId: string | null
}

/**
 * The seam that keeps a future bot/gateway implementation from touching
 * newsletter code. Plain incoming webhooks cannot send components (buttons) —
 * only application-owned webhooks can — so if interactive newsletters are ever
 * wanted, a second implementation of this interface is the whole change.
 */
export interface DiscordPublisher {
  verify(target: PublishTarget): Promise<ProbeResult>
  identify(target: PublishTarget): Promise<WebhookIdentity>
  send(target: PublishTarget, message: OutboundMessage): Promise<{ messageId: string }>
  edit(target: PublishTarget, messageId: string, message: OutboundMessage): Promise<void>
  delete(target: PublishTarget, messageId: string): Promise<void>
  readonly supportsComponents: boolean
}
