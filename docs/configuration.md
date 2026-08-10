# Configuration

[← README](../README.md) · [Installation](installation.md) · [How it works](how-it-works.md)

## Environment variables

| Variable | Default | What it does |
| --- | --- | --- |
| `APP_SECRET` | *required* | Encrypts every stored credential and webhook URL at rest (AES-256-GCM). Minimum 16 characters; generate with `openssl rand -base64 48`. |
| `TZ` | `UTC` | Period boundaries and cron schedules are evaluated in this zone. Set it to how *you* think about "this month". |
| `DELETE_DRY_RUN` | `true` | While on, the executor announces and logs but never deletes. Any value other than the string `false` keeps it on. |
| `DATA_DIR` | `./data` | SQLite, the poster cache and rendered collages. Docker sets `/data`. |
| `PORT` | `3901` | A Hatsune Miku reference, and now load-bearing. |
| `HOST` | `0.0.0.0` | Bind address. |
| `LOG_LEVEL` | `info` | `fatal` · `error` · `warn` · `info` · `debug` · `trace` |
| `WEB_ORIGIN` | `http://localhost:5173` | Vite dev server origin, allowed through CORS in development only. |
| `NODE_ENV` | `development` | The image sets `production`. |
| `ENV_FILE` | — | Explicit path to the env file, skipping the search below. |

Everything else — connections, Discord channels, templates, schedules, retention rules — is
configured in the UI and stored in the database. There is no config file to edit.

## How `.env` is found

Loading uses Node's own `process.loadEnvFile`, so there is no `dotenv` dependency. The file is
located by **walking up** from the working directory (five levels), because `npm run dev` runs the
server workspace with `apps/server` as its cwd while `.env` lives at the repo root — so it is found
whichever way you launch.

Real environment variables always win over the file, which is what keeps docker-compose's
`environment:` block authoritative over any `.env` that ends up inside an image.

A **relative `DATA_DIR` is resolved against the directory holding `.env`**, not the cwd. Anchoring it
to the cwd would put the database in `apps/server/data` under `npm run dev` and in `./data` when
launched from the repo root — one install, two databases, and a very confusing evening.

## Accounts

One admin account, created by the setup wizard on first run. No roles, no invite flow, **no password
reset** — "exactly one user" is a database invariant, not a convention. The design reasoning is in
[How it works](how-it-works.md#authentication).

Practical consequences:

- Losing the password means editing the database. There is no email flow to fall back on.
- Changing `APP_SECRET` does **not** invalidate passwords or sessions — only stored connection
  secrets, which then have to be re-entered.
- Signing out elsewhere: changing your password revokes every other session.

## Connections

Each connection is a base URL plus a secret, tested from the Connections page before it is saved.
Secrets are encrypted at rest and **never returned** by the API — endpoints report `hasSecret`, and
updating a connection without supplying `secret` keeps the stored one.

Health is per-connection: the header reads **Ready** only when every *required* connection is
configured, enabled and last checked OK.
