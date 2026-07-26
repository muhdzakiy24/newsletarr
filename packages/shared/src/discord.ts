import { z } from 'zod'

export const DiscordEmbedImage = z.object({
  /** Either an https URL, or `attachment://<filename>` for a multipart upload. */
  url: z.string(),
})

export const DiscordEmbed = z.object({
  title: z.string().optional(),
  description: z.string().optional(),
  url: z.string().optional(),
  color: z.number().int().min(0).max(0xffffff).optional(),
  timestamp: z.string().optional(),
  image: DiscordEmbedImage.optional(),
  thumbnail: DiscordEmbedImage.optional(),
  footer: z.object({ text: z.string(), icon_url: z.string().optional() }).optional(),
  author: z.object({ name: z.string(), url: z.string().optional(), icon_url: z.string().optional() }).optional(),
  fields: z
    .array(z.object({ name: z.string(), value: z.string(), inline: z.boolean().optional() }))
    .optional(),
})
export type DiscordEmbed = z.infer<typeof DiscordEmbed>

/** One outbound message: JSON body plus any collages to upload alongside it. */
export const DiscordPayload = z.object({
  content: z.string().optional(),
  embeds: z.array(DiscordEmbed).default([]),
  username: z.string().optional(),
  avatarUrl: z.string().optional(),
  attachments: z
    .array(z.object({ filename: z.string(), contentType: z.string(), sizeBytes: z.number() }))
    .default([]),
})
export type DiscordPayload = z.infer<typeof DiscordPayload>

export const DiscordTargetInput = z.object({
  label: z.string().min(1).max(80),
  /** Stored encrypted — it is a bearer credential for posting to the channel. */
  webhookUrl: z.string().min(1).optional(),
  /** Post into a thread of the webhook's channel instead of the channel itself. */
  threadId: z.string().max(40).nullish(),
  username: z.string().max(80).nullish(),
  avatarUrl: z.string().max(500).nullish(),
  enabled: z.boolean().default(true),
})
export type DiscordTargetInput = z.infer<typeof DiscordTargetInput>

export const DiscordTargetPublic = z.object({
  id: z.string(),
  label: z.string(),
  hasWebhook: z.boolean(),
  /** Derived from the webhook object, never from the secret URL. */
  channelId: z.string().nullable(),
  guildId: z.string().nullable(),
  webhookName: z.string().nullable(),
  threadId: z.string().nullable(),
  username: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  enabled: z.boolean(),
  lastCheckAt: z.number().nullable(),
  lastCheckOk: z.boolean().nullable(),
  lastCheckError: z.string().nullable(),
  createdAt: z.number(),
})
export type DiscordTargetPublic = z.infer<typeof DiscordTargetPublic>
