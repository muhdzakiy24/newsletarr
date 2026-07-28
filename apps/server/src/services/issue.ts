import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt } from 'drizzle-orm'
import {
  DISCORD_LIMITS,
  SECTION_LABELS,
  SECTION_META,
  TemplateConfig,
  embedCharCount,
  truncate,
  type Cadence,
  type CollageLayout,
  type DiscordEmbed,
  type RenderedIssue,
  type SectionKind,
} from '@newsletarr/shared'
import { db, schema } from '../db/index.js'
import { decryptSecret } from '../crypto/secrets.js'
import { renderCollage, saveCollage, type CollageTile } from '../render/collage.js'
import { getPoster, type PosterSource } from '../render/posterCache.js'
import { renderTemplate, type TemplateContext } from '../render/template.js'
import { publisher } from '../publish/webhookPublisher.js'
import type { OutboundAttachment, OutboundMessage } from '../publish/publisher.js'
import { formatDay, nextPeriod, resolvePeriod, scheduleReached, type Period } from './period.js'
import { seasonLabel, seasonRangeLabel } from './seasons.js'
import { audit, recordJobRun } from './jobs.js'
import { parseJson } from '../util.js'

/**
 * Issue assembly: library rows in, Discord messages out.
 *
 * Preview and publish call the same `renderIssue`, which is the whole reason the
 * preview is trustworthy — it is not a mock-up of the post, it is the post with
 * the HTTP call left off. Collages are written to the same content-addressed
 * files the publisher uploads.
 */

type MediaRow = typeof schema.mediaItems.$inferSelect

/** One line of a section, already reduced to what the templates and the collage need. */
interface SectionEntry {
  /** `media_items.id`, or `upcoming_items.id` for the Upcoming section. */
  id: string
  /** Set on Leaving rows, so publishing can move them `approved → announced`. */
  removalId?: string
  ctx: TemplateContext
  poster: PosterSource | null
}

interface RenderedSection {
  section: SectionKind
  templateId: string | null
  /** Items available, before `maxItems` clipping. */
  count: number
  included: boolean
  entryIds: string[]
  removalIds: string[]
  collageHash: string | null
  collageFile: string | null
  embed: DiscordEmbed | null
  attachment: OutboundAttachment | null
}

export interface RenderedIssueInternal {
  period: Period
  sections: RenderedSection[]
  messages: Array<{ embeds: DiscordEmbed[]; attachments: OutboundAttachment[] }>
  warnings: string[]
}

/** Thrown when an issue for this target+period already exists. Fastify reads `statusCode`. */
export class IssueConflictError extends Error {
  readonly statusCode = 409
  constructor(
    message: string,
    readonly issueId: string,
  ) {
    super(message)
    this.name = 'IssueConflictError'
  }
}

// ---------------------------------------------------------------- contexts

function mediaContext(row: MediaRow, extra: TemplateContext = {}): TemplateContext {
  const genres = parseJson<string[]>(row.genresJson, [])
  return {
    title: row.title,
    year: row.year,
    kind: row.kind,
    runtime: row.runtimeMin ? `${row.runtimeMin} min` : '',
    rating: row.communityRating ? row.communityRating.toFixed(1) : '',
    genres: genres.slice(0, 3).join(', '),
    seasonLabel: '',
    leavingDate: '',
    releaseDate: '',
    requestedBy: '',
    ...extra,
  }
}

function posterOf(row: MediaRow): PosterSource {
  return {
    jellyfinId: row.jellyfinId,
    posterTag: row.posterTag,
    tmdbId: row.tmdbId,
    kind: row.kind as PosterSource['kind'],
  }
}

// ---------------------------------------------------------------- collection

/**
 * Everything added inside the window.
 *
 * Jellyfin creates a series row and its season rows at the same instant, so a
 * brand-new show lands in the window three times over. Grouping by series is
 * what stops "Show", "Show S01" and "Show S02" eating three slots of a ten-tile
 * collage. Row order is already newest-first, and a group's first row is its
 * newest, so first-appearance order is the correct output order.
 */
function collectNew(period: Period, config: TemplateConfig): SectionEntry[] {
  const rows = db
    .select()
    .from(schema.mediaItems)
    .where(
      and(
        isNull(schema.mediaItems.removedFromJellyfinAt),
        gte(schema.mediaItems.dateCreated, period.start),
        lt(schema.mediaItems.dateCreated, period.end),
      ),
    )
    .orderBy(desc(schema.mediaItems.dateCreated))
    .all()

  const order: string[] = []
  const groups = new Map<string, { base: MediaRow | null; seasons: MediaRow[]; parentId: string | null }>()

  for (const row of rows) {
    const isSeason = row.kind === 'season' && row.parentId
    // Ungrouped, a season still keys uniquely — it just never merges with a sibling.
    const key = !isSeason ? row.id : config.groupSeasons ? (row.parentId as string) : `${row.parentId}:${row.id}`
    let group = groups.get(key)
    if (!group) {
      group = { base: null, seasons: [], parentId: row.parentId }
      groups.set(key, group)
      order.push(key)
    }
    if (isSeason) group.seasons.push(row)
    else group.base = row
  }

  // Series that did not themselves land in the window, but whose seasons did.
  const missing = order
    .map((key) => groups.get(key))
    .filter((g): g is NonNullable<typeof g> => Boolean(g && !g.base && g.parentId))
    .map((g) => g.parentId as string)
  const parents = new Map(
    missing.length
      ? db.select().from(schema.mediaItems).where(inArray(schema.mediaItems.id, missing)).all().map((r) => [r.id, r])
      : [],
  )

  const entries: SectionEntry[] = []
  for (const key of order) {
    const group = groups.get(key)
    if (!group) continue
    // A season whose series is missing from the cache entirely stands on its own
    // rather than being dropped from the issue.
    const base = group.base ?? parents.get(group.parentId ?? '') ?? group.seasons[0]
    if (!base) continue
    const seasons = base.kind === 'season' ? [] : group.seasons
    entries.push({
      id: base.id,
      ctx: mediaContext(base, { seasonLabel: seasons.length ? seasonRangeLabel(seasons) : '' }),
      poster: posterOf(base),
    })
  }
  return entries
}

/**
 * Items already approved for deletion. Only dated ones: an announcement without
 * a date tells nobody anything, and `remove_after` is what the notice-period
 * gate is measured against.
 */
function collectLeaving(period: Period): SectionEntry[] {
  const rows = db
    .select({ removal: schema.removals, item: schema.mediaItems })
    .from(schema.removals)
    .innerJoin(schema.mediaItems, eq(schema.mediaItems.id, schema.removals.mediaItemId))
    .where(
      and(
        inArray(schema.removals.state, ['approved', 'announced']),
        isNotNull(schema.removals.removeAfter),
        gte(schema.removals.removeAfter, period.start),
      ),
    )
    .orderBy(asc(schema.removals.removeAfter))
    .all()

  return rows.map(({ removal, item }) => ({
    id: item.id,
    removalId: removal.id,
    ctx: mediaContext(item, {
      seasonLabel: item.kind === 'season' ? seasonLabel(item) : '',
      leavingDate: formatDay(removal.removeAfter as number, true),
    }),
    poster: posterOf(item),
  }))
}

/** Anything releasing in the *next* period — this issue's job is to trail it. */
function collectUpcoming(period: Period, config: TemplateConfig): SectionEntry[] {
  const next = nextPeriod(period)
  const rows = db
    .select()
    .from(schema.upcomingItems)
    .where(and(gte(schema.upcomingItems.releaseAt, next.start), lt(schema.upcomingItems.releaseAt, next.end)))
    .orderBy(asc(schema.upcomingItems.releaseAt))
    .all()

  const seen = new Set<string>()
  const entries: SectionEntry[] = []
  for (const row of rows) {
    // A season premiere arrives as one calendar row per episode; collapse them
    // to the season, keeping the earliest air date.
    const key = config.groupSeasons && row.kind !== 'movie' ? `${row.title}|${row.seasonNumber ?? ''}` : row.id
    if (seen.has(key)) continue
    seen.add(key)

    entries.push({
      id: row.id,
      ctx: {
        title: row.title,
        year: row.year,
        kind: row.kind,
        runtime: '',
        rating: '',
        genres: '',
        seasonLabel: row.seasonNumber === null ? '' : `S${String(row.seasonNumber).padStart(2, '0')}`,
        leavingDate: '',
        releaseDate: row.releaseAt ? formatDay(row.releaseAt, true) : '',
        requestedBy: row.requestedBy ?? '',
      },
      // No Jellyfin id — the item is not on the server yet — so artwork comes
      // from TMDB, or the collage draws a titled placeholder.
      poster: row.tmdbId
        ? { jellyfinId: '', posterTag: null, tmdbId: row.tmdbId, kind: row.kind === 'movie' ? 'movie' : 'series' }
        : null,
    })
  }
  return entries
}

// ---------------------------------------------------------------- rendering

/** The enabled template for a section, or the schema defaults if none is usable. */
function templateFor(section: SectionKind): { id: string | null; config: TemplateConfig } {
  const row = db
    .select()
    .from(schema.templates)
    .where(and(eq(schema.templates.section, section), eq(schema.templates.enabled, true)))
    .orderBy(asc(schema.templates.createdAt))
    .get()

  const fallback = () => TemplateConfig.parse({ color: SECTION_META[section].defaultColor, collage: {} })
  if (!row) return { id: null, config: fallback() }
  const parsed = TemplateConfig.safeParse(parseJson<unknown>(row.configJson, null))
  return { id: row.id, config: parsed.success ? parsed.data : fallback() }
}

function badgeFor(entry: SectionEntry, badge: CollageLayout['badge']): string | null {
  if (badge === 'none') return null
  const value = entry.ctx[badge === 'leavingDate' ? 'leavingDate' : badge]
  return value === null || value === undefined || value === '' ? null : String(value)
}

/** The server's own name, for `{{serverName}}`. Falls back to the product noun. */
function serverName(): string {
  const row = db.select().from(schema.connections).where(eq(schema.connections.kind, 'jellyfin')).get()
  return row?.label?.trim() || 'Jellyfin'
}

async function renderSection(
  section: SectionKind,
  entries: SectionEntry[],
  period: Period,
  template: { id: string | null; config: TemplateConfig },
  warnings: string[],
): Promise<RenderedSection> {
  const { id: templateId, config } = template
  const meta = SECTION_META[section]

  const empty: RenderedSection = {
    section,
    templateId,
    count: entries.length,
    included: false,
    entryIds: [],
    removalIds: [],
    collageHash: null,
    collageFile: null,
    embed: null,
    attachment: null,
  }
  if (entries.length === 0 && config.hideWhenEmpty) return empty

  const header: TemplateContext = {
    periodLabel: period.label,
    monthName: period.monthName,
    monthShort: period.monthShort,
    year: period.year,
    count: entries.length,
    sectionLabel: SECTION_LABELS[period.cadence][section],
    emoji: meta.defaultEmoji,
    serverName: serverName(),
  }

  const shown = entries.slice(0, config.maxItems)
  const title = truncate(renderTemplate(config.titleTemplate, header), DISCORD_LIMITS.EMBED_TITLE)
  const footerText = truncate(renderTemplate(config.footerTemplate, header), DISCORD_LIMITS.EMBED_FOOTER)

  const body = shown.map((e) => renderTemplate(config.itemTemplate, e.ctx)).join(config.itemJoiner)
  const overflow =
    entries.length > shown.length
      ? renderTemplate(config.overflowTemplate, { ...header, count: entries.length - shown.length })
      : ''
  const intro = renderTemplate(config.introTemplate, header)

  // A maxed-out description plus title plus footer can exceed the 6000-character
  // whole-message budget on its own, so the description is trimmed against what
  // the rest of the embed has already spent.
  const descBudget = Math.max(
    0,
    Math.min(DISCORD_LIMITS.EMBED_DESCRIPTION, DISCORD_LIMITS.TOTAL_CHARS - title.length - footerText.length - 8),
  )
  const description = truncate([intro, body, overflow].filter(Boolean).join('\n\n'), descBudget)

  const embed: DiscordEmbed = { color: config.color }
  if (title) embed.title = title
  if (description) embed.description = description
  if (footerText) embed.footer = { text: footerText }

  let attachment: OutboundAttachment | null = null
  let collageHash: string | null = null
  let collageFile: string | null = null

  if (config.includeCollage && shown.length > 0) {
    const tiles: CollageTile[] = await Promise.all(
      shown.map(async (entry) => ({
        id: entry.id,
        title: String(entry.ctx['title'] ?? ''),
        badge: badgeFor(entry, config.collage.badge),
        poster: entry.poster ? await getPoster(entry.poster) : null,
      })),
    )
    const collage = await renderCollage(tiles, config.collage)
    await saveCollage(collage)
    warnings.push(...collage.warnings.map((w) => `${meta.label}: ${w}`))

    const missing = tiles.filter((t) => !t.poster)
    if (missing.length > 0) {
      warnings.push(`${meta.label}: no artwork for ${missing.map((t) => t.title).join(', ')} — drawn as placeholders.`)
    }

    // attachment:// rather than a Jellyfin URL — Discord's CDN cannot reach a
    // LAN-only server, and would render the embed blank.
    embed.image = { url: `attachment://${collage.filename}` }
    attachment = { filename: collage.filename, contentType: collage.contentType, buffer: collage.buffer }
    collageHash = collage.hash
    collageFile = collage.filename
  }

  return {
    ...empty,
    included: true,
    entryIds: shown.map((e) => e.id),
    removalIds: shown.map((e) => e.removalId).filter((id): id is string => Boolean(id)),
    collageHash,
    collageFile,
    embed,
    attachment,
  }
}

/**
 * Greedy packing into messages. Three sections fit one message comfortably; this
 * only matters if someone adds sections or raises the limits, and the failure it
 * prevents is Discord rejecting the whole publish.
 */
function packMessages(sections: RenderedSection[]): Array<{ embeds: DiscordEmbed[]; attachments: OutboundAttachment[] }> {
  const messages: Array<{ embeds: DiscordEmbed[]; attachments: OutboundAttachment[] }> = []
  let current: { embeds: DiscordEmbed[]; attachments: OutboundAttachment[] } | null = null
  let chars = 0

  for (const section of sections) {
    if (!section.embed) continue
    const cost = embedCharCount(section.embed)
    const overflows =
      !current ||
      current.embeds.length >= DISCORD_LIMITS.EMBEDS_PER_MESSAGE ||
      chars + cost > DISCORD_LIMITS.TOTAL_CHARS ||
      (section.attachment ? current.attachments.length >= DISCORD_LIMITS.ATTACHMENTS_PER_MESSAGE : false)

    if (overflows) {
      current = { embeds: [], attachments: [] }
      messages.push(current)
      chars = 0
    }
    current!.embeds.push(section.embed)
    if (section.attachment) current!.attachments.push(section.attachment)
    chars += cost
  }
  return messages
}

export async function renderIssue(opts: {
  cadence: Cadence
  anchor?: number | null
  sections: SectionKind[]
}): Promise<RenderedIssueInternal> {
  const period = resolvePeriod(opts.cadence, opts.anchor ?? Date.now())
  const warnings: string[] = []

  const rendered: RenderedSection[] = []
  for (const section of opts.sections) {
    const template = templateFor(section)
    const entries =
      section === 'new'
        ? collectNew(period, template.config)
        : section === 'leaving'
          ? collectLeaving(period)
          : collectUpcoming(period, template.config)
    rendered.push(await renderSection(section, entries, period, template, warnings))
  }

  return { period, sections: rendered, messages: packMessages(rendered), warnings }
}

/** Preview shape: same render, attachments swapped for URLs the browser can fetch. */
export function toPreview(rendered: RenderedIssueInternal): RenderedIssue {
  return {
    period: {
      cadence: rendered.period.cadence,
      key: rendered.period.key,
      start: rendered.period.start,
      end: rendered.period.end,
      label: rendered.period.label,
    },
    sections: rendered.sections.map((s) => ({ section: s.section, count: s.count, included: s.included })),
    messages: rendered.messages.map((m) => ({
      embeds: m.embeds,
      attachments: m.attachments.map((a) => ({
        filename: a.filename,
        url: `/api/collages/${a.filename}`,
        sizeBytes: a.buffer.byteLength,
      })),
      charCount: m.embeds.reduce((n, e) => n + embedCharCount(e), 0),
    })),
    warnings: rendered.warnings,
  }
}

// ---------------------------------------------------------------- publishing

function outbound(
  message: { embeds: DiscordEmbed[]; attachments: OutboundAttachment[] },
  target: typeof schema.discordTargets.$inferSelect,
): OutboundMessage {
  return {
    embeds: message.embeds,
    attachments: message.attachments,
    username: target.username,
    avatarUrl: target.avatarUrl,
  }
}

/** Strips the buffers — what gets stored on the issue for audit and diffing. */
function payloadSnapshot(rendered: RenderedIssueInternal): string {
  return JSON.stringify(
    rendered.messages.map((m) => ({ embeds: m.embeds, attachments: m.attachments.map((a) => a.filename) })),
  )
}

export interface PublishOptions {
  cadence: Cadence
  anchor?: number | null
  sections: SectionKind[]
  targetId: string
  actor?: string
  /** `update` edits the already-published messages in place instead of refusing. */
  mode?: 'create' | 'update'
}

/**
 * Renders and posts an issue.
 *
 * Idempotency is `target + period`, enforced by a UNIQUE column rather than a
 * check-then-insert, so a double-clicked button and a double-fired cron both
 * lose the race cleanly instead of posting twice.
 */
export async function publishIssue(opts: PublishOptions): Promise<{
  issueId: string
  period: Period
  messageIds: string[]
  updated: boolean
  warnings: string[]
}> {
  const target = db.select().from(schema.discordTargets).where(eq(schema.discordTargets.id, opts.targetId)).get()
  if (!target) throw Object.assign(new Error('Discord target not found.'), { statusCode: 404 })
  if (!target.enabled) throw Object.assign(new Error(`Target "${target.label}" is disabled.`), { statusCode: 400 })
  if (!target.webhookUrlEnc) {
    throw Object.assign(new Error(`Target "${target.label}" has no webhook URL stored.`), { statusCode: 400 })
  }

  const rendered = await renderIssue(opts)
  if (rendered.messages.length === 0) {
    throw Object.assign(new Error('Nothing to publish — every section is empty.'), { statusCode: 400 })
  }

  const publishTarget = { webhookUrl: decryptSecret(target.webhookUrlEnc), threadId: target.threadId }
  const idempotencyKey = `${target.id}:${rendered.period.key}`
  const existing = db.select().from(schema.issues).where(eq(schema.issues.idempotencyKey, idempotencyKey)).get()

  if (existing?.state === 'published' && opts.mode !== 'update') {
    throw new IssueConflictError(
      `${rendered.period.label} has already been published to "${target.label}". Re-send with mode "update" to edit that post in place.`,
      existing.id,
    )
  }

  const now = Date.now()
  const issueId = existing?.id ?? randomUUID()

  db.transaction((tx) => {
    if (existing) {
      tx.update(schema.issues)
        .set({ state: 'publishing', error: null, cadence: rendered.period.cadence, updatedAt: now })
        .where(eq(schema.issues.id, issueId))
        .run()
    } else {
      tx.insert(schema.issues)
        .values({
          id: issueId,
          period: rendered.period.key,
          cadence: rendered.period.cadence,
          periodStart: rendered.period.start,
          periodEnd: rendered.period.end,
          state: 'publishing',
          targetId: target.id,
          idempotencyKey,
          createdAt: now,
          updatedAt: now,
        })
        .run()
    }

    tx.delete(schema.issueSections).where(eq(schema.issueSections.issueId, issueId)).run()
    rendered.sections
      .filter((s) => s.included)
      .forEach((section, i) => {
        tx.insert(schema.issueSections)
          .values({
            id: randomUUID(),
            issueId,
            section: section.section,
            templateId: section.templateId,
            itemIdsJson: JSON.stringify(section.section === 'upcoming' ? [] : section.entryIds),
            upcomingIdsJson: JSON.stringify(section.section === 'upcoming' ? section.entryIds : []),
            collageHash: section.collageHash,
            collageFile: section.collageFile,
            sortOrder: i,
          })
          .run()
      })
  })

  const priorMessages = db
    .select()
    .from(schema.discordMessages)
    .where(eq(schema.discordMessages.issueId, issueId))
    .orderBy(asc(schema.discordMessages.sequence))
    .all()
  /**
   * Reuse the messages already on Discord when there are any — either because
   * this is an explicit in-place update, or because a previous attempt died
   * halfway and left some of them posted. Without this, retrying a publish that
   * failed on message 2 of 3 posts message 1 a second time.
   */
  const reuse = opts.mode === 'update' || existing?.state === 'failed' || existing?.state === 'publishing'
  let edited = false

  const messageIds: string[] = []
  try {
    for (const [i, message] of rendered.messages.entries()) {
      const body = outbound(message, target)
      const prior = reuse ? priorMessages[i] : undefined
      if (prior) {
        await publisher.edit(publishTarget, prior.messageId, body)
        db.update(schema.discordMessages)
          .set({ editedAt: Date.now() })
          .where(eq(schema.discordMessages.id, prior.id))
          .run()
        messageIds.push(prior.messageId)
        edited = true
      } else {
        const sent = await publisher.send(publishTarget, body)
        db.insert(schema.discordMessages)
          .values({
            id: randomUUID(),
            issueId,
            targetId: target.id,
            messageId: sent.messageId,
            sequence: i,
            createdAt: Date.now(),
          })
          .run()
        messageIds.push(sent.messageId)
      }
    }

    // The issue got shorter than it was — a section emptied out, say. Leaving the
    // surplus posts up would show readers a "Leaving" list that no longer exists.
    for (const stale of reuse ? priorMessages.slice(rendered.messages.length) : []) {
      await publisher.delete(publishTarget, stale.messageId).catch(() => {})
      db.delete(schema.discordMessages).where(eq(schema.discordMessages.id, stale.id)).run()
    }
  } catch (err) {
    db.update(schema.issues)
      .set({ state: 'failed', error: (err as Error).message, updatedAt: Date.now() })
      .where(eq(schema.issues.id, issueId))
      .run()
    throw err
  }

  const publishedAt = Date.now()
  db.transaction((tx) => {
    tx.update(schema.issues)
      .set({ state: 'published', publishedAt, error: null, payloadJson: payloadSnapshot(rendered), updatedAt: publishedAt })
      .where(eq(schema.issues.id, issueId))
      .run()

    // The deletion gate closes here: an item is only executable once it has
    // appeared in a *published* Leaving section. Nothing else sets `announced`.
    const announced = rendered.sections.flatMap((s) => (s.section === 'leaving' ? s.removalIds : []))
    if (announced.length > 0) {
      tx.update(schema.removals)
        .set({ state: 'announced', announcedIssueId: issueId, announcedAt: publishedAt, updatedAt: publishedAt })
        .where(and(inArray(schema.removals.id, announced), eq(schema.removals.state, 'approved')))
        .run()
    }
  })

  audit({
    action: edited ? 'issue.update' : 'issue.publish',
    targetKind: 'issue',
    targetId: issueId,
    actor: opts.actor ?? 'system',
    detail: {
      period: rendered.period.key,
      target: target.label,
      messageIds,
      sections: rendered.sections.filter((s) => s.included).map((s) => ({ section: s.section, count: s.count })),
    },
  })

  return { issueId, period: rendered.period, messageIds, updated: edited, warnings: rendered.warnings }
}

// ------------------------------------------------------- scheduled publishing

export interface ScheduledRun {
  /** `label period` per target, marked `(edited)` when an existing post was updated. */
  published: string[]
  /** Due targets that did nothing for a reason time may fix — an empty period, no webhook. */
  skipped: string[]
  failed: Array<{ target: string; error: string }>
}

const cadenceOf = (stored: string): Cadence => (stored === 'weekly' ? 'weekly' : 'monthly')

/**
 * The scheduled half of publishing: every enabled target whose moment inside the
 * current period has arrived (`scheduleReached`) gets `publishIssue`.
 *
 * Always `mode: 'update'`, never `create`, because `publishIssue` is already
 * create-or-update — with no issue row it inserts and posts, with one it edits the
 * same message ids. So one call covers both the first send of the period and the
 * daily refresh that keeps "New this month" current in the post people have
 * already read, and the 409 stays where it belongs: stopping a human from
 * double-clicking Send.
 *
 * Nothing here reimplements any part of publishing. In particular the
 * `approved → announced` transition stays inside `publishIssue`'s final
 * transaction — a scheduled issue announces deletions exactly like a manual one,
 * which is the whole reason this goes through `publishIssue` at all.
 *
 * Two concurrent runs still lose at `issues.idempotency_key`: one INSERT wins.
 *
 * Returns null when nothing was due, so an hourly tick leaves no trail of empty
 * job runs behind it.
 */
export async function publishScheduled(now: Date = new Date()): Promise<ScheduledRun | null> {
  const due = db
    .select()
    .from(schema.discordTargets)
    .where(and(eq(schema.discordTargets.enabled, true), eq(schema.discordTargets.scheduleEnabled, true)))
    .all()
    .filter((t) =>
      scheduleReached({ cadence: cadenceOf(t.scheduleCadence), day: t.scheduleDay, hour: t.scheduleHour }, now),
    )

  if (due.length === 0) return null

  return recordJobRun('newsletter:publish', async () => {
    const run: ScheduledRun = { published: [], skipped: [], failed: [] }

    for (const target of due) {
      const cadence = cadenceOf(target.scheduleCadence)
      const period = resolvePeriod(cadence, now.getTime())
      const existing = db
        .select()
        .from(schema.issues)
        .where(eq(schema.issues.idempotencyKey, `${target.id}:${period.key}`))
        .get()

      // Already out, and this target does not want it kept current: done for the period.
      if (existing?.state === 'published' && !target.scheduleRefresh) continue

      try {
        const result = await publishIssue({
          cadence,
          anchor: now.getTime(),
          sections: ['new', 'leaving', 'upcoming'],
          targetId: target.id,
          actor: 'scheduler',
          mode: 'update',
        })
        run.published.push(`${target.label} ${result.period.key}${result.updated ? ' (edited)' : ''}`)
      } catch (err) {
        // A 400 is a state an hour or a day may fix — an empty period on day one,
        // a target whose webhook was never stored. Not a red job run.
        const message = (err as Error).message
        if ((err as { statusCode?: number }).statusCode === 400) run.skipped.push(`${target.label}: ${message}`)
        else run.failed.push({ target: target.label, error: message })
      }
    }

    return run
  })
}
