# Development

[← README](../README.md) · [Configuration](configuration.md) · [API reference](api.md)

```bash
git clone https://github.com/muhdzakiy24/newsletarr && cd newsletarr
cp .env.example .env
echo "APP_SECRET=$(openssl rand -base64 48)" >> .env

npm install
npm run dev
```

`npm run dev` starts the API on **:3901** and the Vite dev server on **:5173** (which proxies `/api`,
so the app talks to a same-origin `/api` in both dev and production). Open <http://localhost:5173>.

If `npm install` reports blocked install scripts, `better-sqlite3` and `sharp` need their native
binaries: `npm approve-scripts better-sqlite3 && npm approve-scripts sharp && npm install`.

**After any Node major upgrade** run `npm rebuild better-sqlite3 sharp`, or the server exits at boot
with `ERR_DLOPEN_FAILED` and a `NODE_MODULE_VERSION` mismatch. The container image sidesteps this
entirely.

## Commands

```bash
npm run dev            # API :3901 + Vite :5173
npm run typecheck      # shared build + tsc --noEmit on server and web
npm run build          # full production build
npm run db:migrate     # apply migrations manually (the server also does this on boot)
npm test -w @newsletarr/server   # node:test, TZ-pinned — period math, templates, retention gates
```

Tests run against `DATA_DIR=./.test-data`, never the real database.

To run the working tree as a container instead of the published image:

```bash
docker compose -f docker-compose-dev.yml up -d --build
```

That builds `newsletarr:local` rather than retagging a GHCR name, so a local build can never be
mistaken for a published one.

## Layout

```
packages/shared/     Zod schemas — the single source of truth for API types.
                     The preview renderer and the send path share these, so they cannot drift.
apps/server/
  auth/              scrypt password hashing, session store, login throttle.
  connectors/        One adapter per upstream service. All optional except Jellyfin,
                     all health-checked from the Connections page.
  render/            posterCache (TMDB → Jellyfin fallback) + collage compositing.
  publish/           DiscordPublisher interface + the webhook implementation.
  services/          Library sync, issue assembly, retention, job runner, audit log.
  scheduler/         In-process cron (croner), TZ-aware.
  migrations/        Hand-written forward-only SQL. Source of truth for DDL.
apps/web/            Vite + React + Tailwind SPA, served by the API in production.
```

## Conventions worth knowing before the first PR

- **`migrations/*.sql` is the schema of record**, not `db/schema.ts`. The Drizzle schema is the
  query/type layer. Adding a column means editing both, plus a new numbered migration.
- **Module resolution is NodeNext in `server` and `shared`** — relative imports carry a `.js`
  extension even though the source is `.ts`. `apps/web` uses Bundler resolution and must not.
- **`verbatimModuleSyntax` is on**, so type-only imports need `import type`.
- **Times are epoch milliseconds** everywhere, stored as SQLite integers. Booleans are 0/1 via
  Drizzle's `{ mode: 'boolean' }`.
- **Never log or return a decrypted secret.** `redact()` in `crypto/secrets.ts` is wired into the
  Fastify error serializer and the job/audit detail writers.
- **New `/api` routes are private by default** — `PUBLIC_ROUTES` in `app.ts` is an explicit
  allow-list.

`CLAUDE.md` at the repo root goes further: it documents the traps that are easy to trip when editing,
including the two hardcoded strings that are key-derivation inputs rather than labels.

## CI

`.github/workflows/ci.yml` gates every push on `npm ci && typecheck && test`, then publishes
`ghcr.io/muhdzakiy24/newsletarr` — `:dev` from `staging`, `:stable` from `main`, semver + `:latest`
from a `v*` tag, `:sha-<short>` always. Images are amd64 + arm64, so a Dockerfile step that only
works on one architecture fails the whole push. Pull requests build amd64 only and push nothing.
