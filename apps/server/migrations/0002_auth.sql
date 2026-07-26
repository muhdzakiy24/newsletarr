-- Single-admin authentication + the setup wizard's completion flag.
--
-- The `singleton` column makes "at most one user" a database invariant rather
-- than a convention: a UNIQUE column that CHECK-constrains itself to the
-- constant 1 admits exactly one row. Growing to multi-user later means dropping
-- this column and adding `role`, which is a plain forward migration.
CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  singleton     INTEGER NOT NULL DEFAULT 1 UNIQUE CHECK (singleton = 1),
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  last_login_at INTEGER
);

-- Sessions store the SHA-256 of the cookie token, never the token itself, so a
-- leaked database file cannot be replayed as a live login. Same reasoning as
-- encrypting connection secrets at rest.
CREATE TABLE sessions (
  token_hash   TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  user_agent   TEXT,
  ip           TEXT
);

CREATE INDEX sessions_expires_at ON sessions (expires_at);
CREATE INDEX sessions_user_id ON sessions (user_id);

-- Small key/value store for app-level state that is not worth a table of its
-- own. First tenant: whether the setup wizard has been dismissed.
CREATE TABLE app_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
