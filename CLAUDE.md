# Working notes for Claude

Read `README.md` first for the architecture rationale. This file covers things that are easy to get
wrong when editing.

## Commands

```bash
npm run dev            # API :8787 + Vite :5173 (proxies /api)
npm run typecheck      # shared build + tsc --noEmit on server and web
npm run build          # full production build
npm run db:migrate     # apply migrations manually (the server also does this on boot)
```

Native modules (`better-sqlite3`, `sharp`) need install scripts approved:
`npm approve-scripts better-sqlite3 && npm approve-scripts sharp && npm install`.

Running the server needs `APP_SECRET` in the environment or it exits with a validation error.

## Conventions that will bite you

- **Module resolution is NodeNext in `server` and `shared`** — relative imports must carry a `.js`
  extension even though the source is `.ts`. `apps/web` uses Bundler resolution and must not.
- **`verbatimModuleSyntax` is on.** Type-only imports need `import type`.
- **`migrations/*.sql` is the source of truth for DDL**, not `db/schema.ts`. The Drizzle schema is the
  query/type layer only. Adding a column means editing both, plus a new numbered migration file.
  Migrations are forward-only and run inside a transaction each.
- **Epoch milliseconds everywhere** for times; SQLite integers. Booleans are 0/1 via Drizzle's
  `{ mode: 'boolean' }`.
- **Never log or return a decrypted secret.** `redact()` in `crypto/secrets.ts` is wired into the
  Fastify error serializer and the job/audit detail writers. Connection endpoints return `hasSecret`,
  never the value.
- **Zod schemas live in `packages/shared`** when both sides need them. Putting a request shape only in
  the server is what lets the preview pane and the send path drift apart.

## The pieces most likely to need care

**Collage rendering (`render/collage.ts`).** Output is content-addressed: the hash covers layout, tile
order, badges and the actual poster bytes, which is what makes "preview == what ships" true. Do not
introduce anything non-deterministic (timestamps, random ordering) into a tile or the layout. SVG has
no text measurement, so placeholder titles wrap via `wrapToLines` against an estimated glyph width —
`AVG_GLYPH_RATIO` errs narrow on purpose. Text needs fonts present in the container; the Dockerfile
installs `fontconfig` + `fonts-dejavu-core` for exactly this reason.

**Discord limits (`shared/limits.ts`).** 10 embeds and 6000 total characters per message, 8 MB per
attachment on a non-boosted guild. The one-collage-per-section design keeps embeds at 3, but item
lists still need splitting by `embedCharCount` before the API rejects them.

**Webhook publishing (`publish/webhookPublisher.ts`).** Requests are serialised per webhook id because
Discord's per-webhook bucket is narrow; 429s are retried from `retry_after`. `send()` passes
`wait=true` because that is the only way to learn the message id needed for later edits. Multipart
bodies must not set `Content-Type` — `FormData` supplies its own boundary.

**Removal state machine (`shared/retention.ts`).** `candidate → approved → announced → executing →
removed`, with `spared` and `failed` as exits. `EXECUTABLE_FROM` is deliberately just `['announced']`.
When milestone 5 lands the executor, the notice-period check belongs in the same transaction as the
state transition — not in a route handler.

## Not yet built

Milestones 3–6 in the README: template engine, issue lifecycle, retention queue, Upcoming. The
scheduler has commented hook points for the monthly publish and the daily removal sweep. There is no
auth on the web UI.
