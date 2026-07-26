-- Initial schema. Epoch-millisecond integers everywhere; booleans are 0/1.

CREATE TABLE connections (
  kind              TEXT PRIMARY KEY,
  label             TEXT,
  base_url          TEXT NOT NULL DEFAULT '',
  secret_enc        TEXT,
  enabled           INTEGER NOT NULL DEFAULT 1,
  extra_json        TEXT NOT NULL DEFAULT '{}',
  last_check_at     INTEGER,
  last_check_ok     INTEGER,
  last_check_error  TEXT,
  last_check_detail TEXT,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE TABLE media_items (
  id                        TEXT PRIMARY KEY,
  jellyfin_id               TEXT NOT NULL UNIQUE,
  kind                      TEXT NOT NULL,
  parent_id                 TEXT REFERENCES media_items(id) ON DELETE SET NULL,
  title                     TEXT NOT NULL,
  sort_title                TEXT,
  year                      INTEGER,
  overview                  TEXT,
  tmdb_id                   TEXT,
  tvdb_id                   TEXT,
  imdb_id                   TEXT,
  library_id                TEXT,
  library_name              TEXT,
  date_created              INTEGER,
  runtime_min               INTEGER,
  official_rating           TEXT,
  community_rating          REAL,
  genres_json               TEXT NOT NULL DEFAULT '[]',
  poster_tag                TEXT,
  is_favorite               INTEGER NOT NULL DEFAULT 0,
  size_bytes                INTEGER,
  child_count               INTEGER,
  last_synced_at            INTEGER NOT NULL,
  removed_from_jellyfin_at  INTEGER
);
CREATE INDEX media_items_date_created_idx ON media_items(date_created DESC);
CREATE INDEX media_items_kind_idx         ON media_items(kind);
CREATE INDEX media_items_library_idx      ON media_items(library_id);
CREATE INDEX media_items_tmdb_idx         ON media_items(tmdb_id);
CREATE INDEX media_items_parent_idx       ON media_items(parent_id);

CREATE TABLE play_stats (
  media_item_id     TEXT PRIMARY KEY REFERENCES media_items(id) ON DELETE CASCADE,
  source            TEXT NOT NULL,
  plays_total       INTEGER NOT NULL DEFAULT 0,
  plays_30d         INTEGER NOT NULL DEFAULT 0,
  plays_90d         INTEGER NOT NULL DEFAULT 0,
  unique_users_90d  INTEGER NOT NULL DEFAULT 0,
  last_played_at    INTEGER,
  refreshed_at      INTEGER NOT NULL
);
CREATE INDEX play_stats_last_played_idx ON play_stats(last_played_at);

CREATE TABLE retention_rules (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  enabled          INTEGER NOT NULL DEFAULT 1,
  priority         INTEGER NOT NULL DEFAULT 100,
  action           TEXT NOT NULL DEFAULT 'suggest',
  grace_days       INTEGER NOT NULL DEFAULT 14,
  min_notice_days  INTEGER NOT NULL DEFAULT 7,
  filter_json      TEXT NOT NULL,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE discord_targets (
  id                TEXT PRIMARY KEY,
  label             TEXT NOT NULL,
  webhook_url_enc   TEXT,
  channel_id        TEXT,
  guild_id          TEXT,
  webhook_name      TEXT,
  thread_id         TEXT,
  username          TEXT,
  avatar_url        TEXT,
  enabled           INTEGER NOT NULL DEFAULT 1,
  last_check_at     INTEGER,
  last_check_ok     INTEGER,
  last_check_error  TEXT,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE TABLE templates (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  section     TEXT NOT NULL,
  enabled     INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX templates_section_idx ON templates(section);

CREATE TABLE issues (
  id               TEXT PRIMARY KEY,
  period           TEXT NOT NULL,
  state            TEXT NOT NULL DEFAULT 'draft',
  target_id        TEXT NOT NULL REFERENCES discord_targets(id) ON DELETE RESTRICT,
  scheduled_for    INTEGER,
  published_at     INTEGER,
  error            TEXT,
  payload_json     TEXT,
  -- Guards against a retry or a double-fired cron posting the same issue twice.
  idempotency_key  TEXT NOT NULL UNIQUE,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX issues_period_idx ON issues(period);
CREATE INDEX issues_state_idx  ON issues(state);

CREATE TABLE issue_sections (
  id             TEXT PRIMARY KEY,
  issue_id       TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  section        TEXT NOT NULL,
  template_id    TEXT REFERENCES templates(id) ON DELETE SET NULL,
  item_ids_json  TEXT NOT NULL DEFAULT '[]',
  upcoming_ids_json TEXT NOT NULL DEFAULT '[]',
  collage_hash   TEXT,
  collage_file   TEXT,
  sort_order     INTEGER NOT NULL DEFAULT 0,
  UNIQUE(issue_id, section)
);

-- Message IDs are what make edit-in-place possible: "New this month" grows all
-- month and "Leaving" shrinks, both by PATCHing the original webhook message.
CREATE TABLE discord_messages (
  id          TEXT PRIMARY KEY,
  issue_id    TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  target_id   TEXT NOT NULL REFERENCES discord_targets(id) ON DELETE CASCADE,
  message_id  TEXT NOT NULL,
  sequence    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  edited_at   INTEGER
);
CREATE INDEX discord_messages_issue_idx ON discord_messages(issue_id);

CREATE TABLE removals (
  id                  TEXT PRIMARY KEY,
  media_item_id       TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
  rule_id             TEXT REFERENCES retention_rules(id) ON DELETE SET NULL,
  state               TEXT NOT NULL DEFAULT 'candidate',
  reason              TEXT NOT NULL DEFAULT '',
  remove_after        INTEGER,
  min_notice_days     INTEGER NOT NULL DEFAULT 7,
  announced_issue_id  TEXT REFERENCES issues(id) ON DELETE SET NULL,
  announced_at        INTEGER,
  snoozed_until       INTEGER,
  executed_at         INTEGER,
  execute_error       TEXT,
  freed_bytes         INTEGER,
  decided_by          TEXT,
  decided_at          INTEGER,
  note                TEXT,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);
-- At most one live removal per item; history is kept via terminal states.
CREATE UNIQUE INDEX removals_active_item_idx
  ON removals(media_item_id)
  WHERE state NOT IN ('removed', 'spared');
CREATE INDEX removals_state_idx        ON removals(state);
CREATE INDEX removals_remove_after_idx ON removals(remove_after);

CREATE TABLE upcoming_items (
  id             TEXT PRIMARY KEY,
  source         TEXT NOT NULL,
  source_id      TEXT NOT NULL,
  title          TEXT NOT NULL,
  year           INTEGER,
  kind           TEXT NOT NULL,
  tmdb_id        TEXT,
  tvdb_id        TEXT,
  release_at     INTEGER,
  release_kind   TEXT NOT NULL DEFAULT 'unknown',
  season_number  INTEGER,
  episode_number INTEGER,
  poster_url     TEXT,
  requested_by   TEXT,
  refreshed_at   INTEGER NOT NULL,
  UNIQUE(source, source_id)
);
CREATE INDEX upcoming_release_idx ON upcoming_items(release_at);

CREATE TABLE audit_log (
  id           TEXT PRIMARY KEY,
  at           INTEGER NOT NULL,
  actor        TEXT NOT NULL DEFAULT 'system',
  action       TEXT NOT NULL,
  target_kind  TEXT,
  target_id    TEXT,
  dry_run      INTEGER NOT NULL DEFAULT 0,
  detail_json  TEXT
);
CREATE INDEX audit_log_at_idx     ON audit_log(at DESC);
CREATE INDEX audit_log_action_idx ON audit_log(action);

CREATE TABLE job_runs (
  id           TEXT PRIMARY KEY,
  job          TEXT NOT NULL,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  ok           INTEGER,
  error        TEXT,
  detail_json  TEXT
);
CREATE INDEX job_runs_job_idx ON job_runs(job, started_at DESC);
