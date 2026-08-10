import { z } from 'zod'
import { MediaKind } from './media.js'

/**
 * Removal lifecycle. Nothing in this app deletes anything that has not passed
 * through `approved` (a human decision) and `announced` (published in a
 * "Leaving" issue at least `minNoticeDays` before `removeAfter`).
 *
 *   candidate ──approve(removeAfter)──▶ approved ──published──▶ announced
 *       │                                  │                        │
 *       └──────── snooze/pin ──────────────┴────────▶ spared        │
 *                                                                   │
 *                                        removeAfter reached ◀──────┘
 *                                                   │
 *                                            executing ──▶ removed
 *                                                   └─────▶ failed
 */
export const RemovalState = z.enum([
  'candidate',
  'approved',
  'announced',
  'executing',
  'removed',
  'spared',
  'failed',
])
export type RemovalState = z.infer<typeof RemovalState>

export const TERMINAL_REMOVAL_STATES: readonly RemovalState[] = ['removed', 'spared']

/** States from which an item may legally be executed. Enforced server-side, not just in the UI. */
export const EXECUTABLE_FROM: readonly RemovalState[] = ['announced']

export const RetentionFilter = z.object({
  kinds: z.array(MediaKind).min(1).default(['movie']),
  libraryIds: z.array(z.string()).default([]),
  /** Only consider items added at least this many days ago. */
  addedBeforeDays: z.number().int().min(0).nullable().default(180),
  /** Only consider items with zero plays in this window. */
  noPlaysInDays: z.number().int().min(0).nullable().default(90),
  /** Hard ceiling on lifetime plays, regardless of recency. */
  maxPlaysTotal: z.number().int().min(0).nullable().default(null),
  excludeFavorites: z.boolean().default(true),
  /** Jellyfin collection names that act as a permanent shield. */
  excludeCollections: z.array(z.string()).default(['Keep Forever']),
  excludeGenres: z.array(z.string()).default([]),
  maxCommunityRating: z.number().min(0).max(10).nullable().default(null),
  /** Only bother with items big enough to be worth reclaiming. */
  minSizeBytes: z.number().int().min(0).nullable().default(null),
})
export type RetentionFilter = z.infer<typeof RetentionFilter>

/**
 * "Never touch this library", as the filter a `protect` rule needs.
 *
 * A hand-built protect rule looks right and silently is not: `matchesFilter`
 * applies all of the above to protect rules too, so the schema defaults would
 * shield only items older than 180 days and unplayed for 90 — and a non-empty
 * `excludeCollections` shields nothing at all for any item whose membership has
 * not synced yet, because an unknown answers "no" there as everywhere else.
 * Every narrowing field is therefore cleared here on purpose.
 */
export const protectLibraryFilter = (libraryId: string): RetentionFilter =>
  RetentionFilter.parse({
    kinds: [...MediaKind.options],
    libraryIds: [libraryId],
    addedBeforeDays: null,
    noPlaysInDays: null,
    maxPlaysTotal: null,
    excludeFavorites: false,
    excludeCollections: [],
    excludeGenres: [],
    maxCommunityRating: null,
    minSizeBytes: null,
  })

export const RetentionRuleInput = z.object({
  name: z.string().min(1).max(120),
  enabled: z.boolean().default(true),
  /** Lower runs first. `protect` rules always evaluate before `suggest` rules. */
  priority: z.number().int().default(100),
  action: z.enum(['suggest', 'protect']).default('suggest'),
  /** Default grace period applied when a candidate is approved without an explicit date. */
  graceDays: z.number().int().min(0).max(365).default(14),
  /** Minimum gap required between the announcing issue and removeAfter. */
  minNoticeDays: z.number().int().min(0).max(90).default(7),
  filter: RetentionFilter,
})
export type RetentionRuleInput = z.infer<typeof RetentionRuleInput>

export const RetentionRule = RetentionRuleInput.extend({
  id: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
})
export type RetentionRule = z.infer<typeof RetentionRule>

export const Removal = z.object({
  id: z.string(),
  mediaItemId: z.string(),
  ruleId: z.string().nullable(),
  state: RemovalState,
  /** Why this surfaced, in plain language, for the curation queue and the newsletter. */
  reason: z.string(),
  /** Epoch ms after which execution is permitted. Null while `candidate`. */
  removeAfter: z.number().nullable(),
  minNoticeDays: z.number().int(),
  announcedIssueId: z.string().nullable(),
  announcedAt: z.number().nullable(),
  executedAt: z.number().nullable(),
  executeError: z.string().nullable(),
  freedBytes: z.number().nullable(),
  decidedBy: z.string().nullable(),
  decidedAt: z.number().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
})
export type Removal = z.infer<typeof Removal>

/**
 * Hand-pick one item into the removal queue.
 *
 * This bypasses the *rules*, not the *gates*: it creates a `candidate` like a
 * scan would, and the item still has to be approved, announced in a published
 * Leaving section, and sit out its notice period before anything is deleted.
 * "I want this gone" is a reason to enter the queue, not to skip it.
 */
export const CreateRemovalInput = z.object({
  mediaItemId: z.string().min(1),
  /** Shown in the curation queue and the newsletter. */
  reason: z.string().min(1).max(500).optional(),
})
export type CreateRemovalInput = z.infer<typeof CreateRemovalInput>

/** Approve a candidate: either an explicit date, or now + graceDays. */
export const ApproveRemovalInput = z
  .object({
    removeAfter: z.number().int().positive().optional(),
    graceDays: z.number().int().min(0).max(365).optional(),
    minNoticeDays: z.number().int().min(0).max(90).optional(),
    note: z.string().max(500).optional(),
  })
  .refine((v) => v.removeAfter !== undefined || v.graceDays !== undefined, {
    message: 'Provide either removeAfter (explicit date) or graceDays (relative).',
  })
export type ApproveRemovalInput = z.infer<typeof ApproveRemovalInput>

export const SnoozeRemovalInput = z.object({
  /** Days to suppress this item from candidacy. Omit to spare it indefinitely. */
  days: z.number().int().min(1).max(3650).optional(),
  note: z.string().max(500).optional(),
})
export type SnoozeRemovalInput = z.infer<typeof SnoozeRemovalInput>

export const RemovalQuery = z.object({
  state: RemovalState.optional(),
  dueBefore: z.coerce.number().int().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
})
export type RemovalQuery = z.infer<typeof RemovalQuery>

/**
 * Reasons an otherwise-due removal is still blocked. Returned by the execution
 * planner so the UI can explain itself instead of silently doing nothing.
 */
export const ExecutionBlock = z.enum([
  'not_announced',
  'notice_period_not_met',
  'remove_after_in_future',
  'no_arr_connection',
  'dry_run',
  'item_missing',
])
export type ExecutionBlock = z.infer<typeof ExecutionBlock>

export const ExecutionPlanEntry = z.object({
  removalId: z.string(),
  mediaItemId: z.string(),
  title: z.string(),
  executable: z.boolean(),
  blocks: z.array(ExecutionBlock),
  /** Which connector would perform the delete, if any. */
  via: z.enum(['radarr', 'sonarr', 'jellyfin', 'none']),
  estimatedFreedBytes: z.number().nullable(),
})
export type ExecutionPlanEntry = z.infer<typeof ExecutionPlanEntry>
