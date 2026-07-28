import { z } from 'zod'
import { DiscordEmbed } from './discord.js'

export const SectionKind = z.enum(['new', 'leaving', 'upcoming'])
export type SectionKind = z.infer<typeof SectionKind>

/**
 * How much time one issue covers. Everything period-shaped hangs off this:
 * the item window, the `{{sectionLabel}}` wording, and the issue key that makes
 * publishing idempotent. A busy server wants weekly, a quiet one monthly.
 */
export const Cadence = z.enum(['weekly', 'monthly'])
export type Cadence = z.infer<typeof Cadence>

export const SECTION_META: Record<SectionKind, { label: string; defaultEmoji: string; defaultColor: number }> = {
  new: { label: 'New', defaultEmoji: '🆕', defaultColor: 0x2ecc71 },
  leaving: { label: 'Leaving', defaultEmoji: '⏳', defaultColor: 0xe67e22 },
  upcoming: { label: 'Coming', defaultEmoji: '📅', defaultColor: 0x5865f2 },
}

/** `{{sectionLabel}}`, which has to read right for whichever cadence is in use. */
export const SECTION_LABELS: Record<Cadence, Record<SectionKind, string>> = {
  monthly: { new: 'New this month', leaving: 'Leaving this month', upcoming: 'Coming next month' },
  weekly: { new: 'New this week', leaving: 'Leaving this week', upcoming: 'Coming next week' },
}

/**
 * Collage geometry. One image per section, so a 40-title month is 3 embeds
 * rather than 40. Output is content-addressed: the same items + layout always
 * produce the same bytes, which is what makes "preview == what ships" true.
 */
export const CollageLayout = z.object({
  columns: z.number().int().min(1).max(8).default(5),
  rows: z.number().int().min(1).max(6).default(2),
  /** Per-poster width in px. Height is derived at a 2:3 aspect ratio. */
  posterWidth: z.number().int().min(80).max(600).default(300),
  gutter: z.number().int().min(0).max(64).default(12),
  padding: z.number().int().min(0).max(128).default(16),
  background: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#0b0b0f'),
  cornerRadius: z.number().int().min(0).max(48).default(8),
  /** Fill the last cell with "+N more" when items exceed columns*rows. */
  showOverflowTile: z.boolean().default(true),
  badge: z.enum(['none', 'leavingDate', 'rating', 'year']).default('none'),
  format: z.enum(['webp', 'jpeg', 'png']).default('webp'),
  quality: z.number().int().min(40).max(100).default(82),
})
export type CollageLayout = z.infer<typeof CollageLayout>

/**
 * Templates use `{{token}}` interpolation against a typed context — no
 * arbitrary code execution. Available tokens are enumerated in TEMPLATE_TOKENS
 * so the editor can offer completion and validate before saving.
 */
export const TEMPLATE_TOKENS = {
  header: ['periodLabel', 'monthName', 'monthShort', 'year', 'count', 'sectionLabel', 'emoji', 'serverName'],
  item: ['title', 'year', 'kind', 'runtime', 'rating', 'genres', 'seasonLabel', 'leavingDate', 'releaseDate', 'requestedBy'],
} as const

export const TemplateConfig = z.object({
  /**
   * e.g. "{{emoji}} New in {{periodLabel}}". Prefer `{{periodLabel}}` over
   * `{{monthName}} {{year}}` — it is the one that still reads correctly if the
   * cadence is switched to weekly.
   */
  titleTemplate: z.string().max(256).default('{{emoji}} {{sectionLabel}} — {{periodLabel}}'),
  /** Prose above the item list. Supports header tokens. */
  introTemplate: z.string().max(2000).default(''),
  /** Rendered once per item, then joined with `itemJoiner`. Supports item tokens. */
  itemTemplate: z.string().max(500).default('**{{title}}**{{#year}} ({{year}}){{/year}}'),
  itemJoiner: z.string().max(20).default(' · '),
  /** Appended when the section has more items than maxItems. */
  overflowTemplate: z.string().max(200).default('… and {{count}} more'),
  footerTemplate: z.string().max(2048).default(''),
  color: z.number().int().min(0).max(0xffffff),
  maxItems: z.number().int().min(1).max(100).default(30),
  /** Collapse episodes into "Show S02" rows instead of listing each episode. */
  groupSeasons: z.boolean().default(true),
  includeCollage: z.boolean().default(true),
  collage: CollageLayout,
  /** Skip the section entirely when it has no items, rather than posting an empty one. */
  hideWhenEmpty: z.boolean().default(true),
})
export type TemplateConfig = z.infer<typeof TemplateConfig>

export const TemplateInput = z.object({
  name: z.string().min(1).max(120),
  section: SectionKind,
  enabled: z.boolean().default(true),
  config: TemplateConfig,
})
export type TemplateInput = z.infer<typeof TemplateInput>

export const Template = TemplateInput.extend({
  id: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
})
export type Template = z.infer<typeof Template>

export const IssueState = z.enum(['draft', 'scheduled', 'publishing', 'published', 'failed'])
export type IssueState = z.infer<typeof IssueState>

/**
 * Which period an issue covers. Resolved server-side because the boundaries are
 * local-time (`TZ`) and the browser's timezone is not the server's — passing an
 * anchor instant and a cadence keeps that decision in one place.
 */
export const PeriodRef = z.object({
  cadence: Cadence.default('monthly'),
  /** Any instant inside the wanted period. Defaults to "now" on the server. */
  anchor: z.number().int().positive().nullish(),
})
export type PeriodRef = z.infer<typeof PeriodRef>

/** A period after the server has pinned it to real boundaries. `end` is exclusive. */
export const ResolvedPeriod = z.object({
  cadence: Cadence,
  /** Stable id — `2026-07` or `2026-W31`. Half of an issue's idempotency key. */
  key: z.string(),
  start: z.number().int(),
  end: z.number().int(),
  /** Human phrasing: "July 2026" or "27 Jul – 2 Aug 2026". */
  label: z.string(),
})
export type ResolvedPeriod = z.infer<typeof ResolvedPeriod>

export const IssueInput = PeriodRef.extend({
  targetId: z.string(),
  sections: z.array(SectionKind).min(1).default(['new', 'leaving', 'upcoming']),
  scheduledFor: z.number().int().positive().nullish(),
})
export type IssueInput = z.infer<typeof IssueInput>

export const IssueSection = z.object({
  id: z.string(),
  issueId: z.string(),
  section: SectionKind,
  templateId: z.string().nullable(),
  itemIds: z.array(z.string()),
  upcomingIds: z.array(z.string()),
  collageHash: z.string().nullable(),
  collageFile: z.string().nullable(),
  sortOrder: z.number().int(),
})
export type IssueSection = z.infer<typeof IssueSection>

export const Issue = z.object({
  id: z.string(),
  /** `ResolvedPeriod.key`. */
  period: z.string(),
  cadence: Cadence,
  periodStart: z.number().nullable(),
  periodEnd: z.number().nullable(),
  state: IssueState,
  targetId: z.string(),
  scheduledFor: z.number().nullable(),
  publishedAt: z.number().nullable(),
  error: z.string().nullable(),
  /** Snapshot of exactly what was sent, for audit and for edit-in-place diffing. */
  payloadJson: z.string().nullable(),
  idempotencyKey: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
})
export type Issue = z.infer<typeof Issue>

export const IssueWithSections = Issue.extend({ sections: z.array(IssueSection) })
export type IssueWithSections = z.infer<typeof IssueWithSections>

/**
 * Result of rendering an issue without sending it — what the preview pane shows.
 * Publishing renders through the same function, so the preview is not a mock-up
 * of the post; it is the post, minus the HTTP call.
 */
export const RenderedIssue = z.object({
  period: ResolvedPeriod,
  sections: z.array(
    z.object({
      section: SectionKind,
      /** Items available, before `maxItems` clipping. */
      count: z.number().int(),
      /** False when the section was dropped by `hideWhenEmpty`. */
      included: z.boolean(),
    }),
  ),
  messages: z.array(
    z.object({
      embeds: z.array(DiscordEmbed),
      attachments: z.array(z.object({ filename: z.string(), url: z.string(), sizeBytes: z.number() })),
      charCount: z.number(),
    }),
  ),
  warnings: z.array(z.string()),
})
export type RenderedIssue = z.infer<typeof RenderedIssue>
