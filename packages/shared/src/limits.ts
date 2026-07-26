/**
 * Discord's hard limits. The collage-per-section design exists mostly to stay
 * comfortably inside EMBEDS_PER_MESSAGE and TOTAL_CHARS — one embed per section
 * instead of one per title.
 */
export const DISCORD_LIMITS = {
  EMBEDS_PER_MESSAGE: 10,
  /** Sum of title + description + fields + footer + author across all embeds. */
  TOTAL_CHARS: 6000,
  EMBED_TITLE: 256,
  EMBED_DESCRIPTION: 4096,
  EMBED_FIELDS: 25,
  EMBED_FIELD_NAME: 256,
  EMBED_FIELD_VALUE: 1024,
  EMBED_FOOTER: 2048,
  EMBED_AUTHOR_NAME: 256,
  CONTENT: 2000,
  /** Non-boosted guild upload ceiling. Collages target well under this. */
  ATTACHMENT_BYTES: 8 * 1024 * 1024,
  ATTACHMENTS_PER_MESSAGE: 10,
} as const

/** Counts the characters Discord counts, so we can split before it rejects us. */
export function embedCharCount(embed: {
  title?: string | null
  description?: string | null
  footer?: { text?: string | null } | null
  author?: { name?: string | null } | null
  fields?: Array<{ name: string; value: string }> | null
}): number {
  let n = 0
  n += embed.title?.length ?? 0
  n += embed.description?.length ?? 0
  n += embed.footer?.text?.length ?? 0
  n += embed.author?.name?.length ?? 0
  for (const f of embed.fields ?? []) n += f.name.length + f.value.length
  return n
}

export function truncate(s: string, max: number): string {
  if (s.length <= max) return s
  if (max <= 1) return s.slice(0, max)
  return `${s.slice(0, max - 1)}…`
}
