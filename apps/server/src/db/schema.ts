import { sqliteTable, text, integer, real } from 'drizzle-orm/sqlite-core'

/**
 * Query/type layer only — `migrations/*.sql` is the source of truth for DDL
 * (including indexes and the partial unique index on removals). Keep the two
 * in sync when adding columns.
 */

/**
 * Single-admin auth. `singleton` exists purely to let the database enforce "at
 * most one user" (see migration 0002) — nothing reads it.
 */
export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  singleton: integer('singleton').notNull().default(1),
  username: text('username').notNull(),
  passwordHash: text('password_hash').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastLoginAt: integer('last_login_at'),
})

/** `tokenHash` is the SHA-256 of the cookie value; the token itself is never stored. */
export const sessions = sqliteTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id').notNull(),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  lastSeenAt: integer('last_seen_at').notNull(),
  userAgent: text('user_agent'),
  ip: text('ip'),
})

export const appSettings = sqliteTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

export const connections = sqliteTable('connections', {
  kind: text('kind').primaryKey(),
  label: text('label'),
  baseUrl: text('base_url').notNull().default(''),
  secretEnc: text('secret_enc'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  extraJson: text('extra_json').notNull().default('{}'),
  lastCheckAt: integer('last_check_at'),
  lastCheckOk: integer('last_check_ok', { mode: 'boolean' }),
  lastCheckError: text('last_check_error'),
  lastCheckDetail: text('last_check_detail'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

export const mediaItems = sqliteTable('media_items', {
  id: text('id').primaryKey(),
  jellyfinId: text('jellyfin_id').notNull(),
  kind: text('kind').notNull(),
  parentId: text('parent_id'),
  title: text('title').notNull(),
  sortTitle: text('sort_title'),
  year: integer('year'),
  overview: text('overview'),
  tmdbId: text('tmdb_id'),
  tvdbId: text('tvdb_id'),
  imdbId: text('imdb_id'),
  libraryId: text('library_id'),
  libraryName: text('library_name'),
  dateCreated: integer('date_created'),
  runtimeMin: integer('runtime_min'),
  officialRating: text('official_rating'),
  communityRating: real('community_rating'),
  genresJson: text('genres_json').notNull().default('[]'),
  /** NULL = collections have never been synced for this item. See migration 0006. */
  collectionsJson: text('collections_json'),
  posterTag: text('poster_tag'),
  isFavorite: integer('is_favorite', { mode: 'boolean' }).notNull().default(false),
  sizeBytes: integer('size_bytes'),
  childCount: integer('child_count'),
  lastSyncedAt: integer('last_synced_at').notNull(),
  removedFromJellyfinAt: integer('removed_from_jellyfin_at'),
})

export const playStats = sqliteTable('play_stats', {
  mediaItemId: text('media_item_id').primaryKey(),
  source: text('source').notNull(),
  playsTotal: integer('plays_total').notNull().default(0),
  plays30d: integer('plays_30d').notNull().default(0),
  plays90d: integer('plays_90d').notNull().default(0),
  uniqueUsers90d: integer('unique_users_90d').notNull().default(0),
  lastPlayedAt: integer('last_played_at'),
  refreshedAt: integer('refreshed_at').notNull(),
})

export const retentionRules = sqliteTable('retention_rules', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  priority: integer('priority').notNull().default(100),
  action: text('action').notNull().default('suggest'),
  graceDays: integer('grace_days').notNull().default(14),
  minNoticeDays: integer('min_notice_days').notNull().default(7),
  filterJson: text('filter_json').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

export const discordTargets = sqliteTable('discord_targets', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
  webhookUrlEnc: text('webhook_url_enc'),
  channelId: text('channel_id'),
  guildId: text('guild_id'),
  webhookName: text('webhook_name'),
  threadId: text('thread_id'),
  username: text('username'),
  avatarUrl: text('avatar_url'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  /** Milestone 4. `scheduleDay` is an ISO day-of-week when weekly, day-of-month when monthly. */
  scheduleEnabled: integer('schedule_enabled', { mode: 'boolean' }).notNull().default(false),
  scheduleCadence: text('schedule_cadence').notNull().default('monthly'),
  scheduleDay: integer('schedule_day').notNull().default(1),
  scheduleHour: integer('schedule_hour').notNull().default(9),
  scheduleRefresh: integer('schedule_refresh', { mode: 'boolean' }).notNull().default(true),
  lastCheckAt: integer('last_check_at'),
  lastCheckOk: integer('last_check_ok', { mode: 'boolean' }),
  lastCheckError: text('last_check_error'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

export const templates = sqliteTable('templates', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  section: text('section').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  configJson: text('config_json').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

export const issues = sqliteTable('issues', {
  id: text('id').primaryKey(),
  /** Cadence-tagged period key: `2026-07` monthly, `2026-W31` weekly. */
  period: text('period').notNull(),
  cadence: text('cadence').notNull().default('monthly'),
  periodStart: integer('period_start'),
  periodEnd: integer('period_end'),
  state: text('state').notNull().default('draft'),
  targetId: text('target_id').notNull(),
  scheduledFor: integer('scheduled_for'),
  publishedAt: integer('published_at'),
  error: text('error'),
  payloadJson: text('payload_json'),
  idempotencyKey: text('idempotency_key').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

export const issueSections = sqliteTable('issue_sections', {
  id: text('id').primaryKey(),
  issueId: text('issue_id').notNull(),
  section: text('section').notNull(),
  templateId: text('template_id'),
  itemIdsJson: text('item_ids_json').notNull().default('[]'),
  upcomingIdsJson: text('upcoming_ids_json').notNull().default('[]'),
  collageHash: text('collage_hash'),
  collageFile: text('collage_file'),
  sortOrder: integer('sort_order').notNull().default(0),
})

export const discordMessages = sqliteTable('discord_messages', {
  id: text('id').primaryKey(),
  issueId: text('issue_id').notNull(),
  targetId: text('target_id').notNull(),
  messageId: text('message_id').notNull(),
  sequence: integer('sequence').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  editedAt: integer('edited_at'),
})

export const removals = sqliteTable('removals', {
  id: text('id').primaryKey(),
  mediaItemId: text('media_item_id').notNull(),
  ruleId: text('rule_id'),
  state: text('state').notNull().default('candidate'),
  reason: text('reason').notNull().default(''),
  removeAfter: integer('remove_after'),
  minNoticeDays: integer('min_notice_days').notNull().default(7),
  announcedIssueId: text('announced_issue_id'),
  announcedAt: integer('announced_at'),
  snoozedUntil: integer('snoozed_until'),
  executedAt: integer('executed_at'),
  executeError: text('execute_error'),
  freedBytes: integer('freed_bytes'),
  decidedBy: text('decided_by'),
  decidedAt: integer('decided_at'),
  note: text('note'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

export const upcomingItems = sqliteTable('upcoming_items', {
  id: text('id').primaryKey(),
  source: text('source').notNull(),
  sourceId: text('source_id').notNull(),
  title: text('title').notNull(),
  year: integer('year'),
  kind: text('kind').notNull(),
  tmdbId: text('tmdb_id'),
  tvdbId: text('tvdb_id'),
  releaseAt: integer('release_at'),
  releaseKind: text('release_kind').notNull().default('unknown'),
  seasonNumber: integer('season_number'),
  episodeNumber: integer('episode_number'),
  posterUrl: text('poster_url'),
  requestedBy: text('requested_by'),
  refreshedAt: integer('refreshed_at').notNull(),
})

export const auditLog = sqliteTable('audit_log', {
  id: text('id').primaryKey(),
  at: integer('at').notNull(),
  actor: text('actor').notNull().default('system'),
  action: text('action').notNull(),
  targetKind: text('target_kind'),
  targetId: text('target_id'),
  dryRun: integer('dry_run', { mode: 'boolean' }).notNull().default(false),
  detailJson: text('detail_json'),
})

export const jobRuns = sqliteTable('job_runs', {
  id: text('id').primaryKey(),
  job: text('job').notNull(),
  startedAt: integer('started_at').notNull(),
  finishedAt: integer('finished_at'),
  ok: integer('ok', { mode: 'boolean' }),
  error: text('error'),
  detailJson: text('detail_json'),
})
