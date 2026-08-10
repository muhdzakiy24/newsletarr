# Working notes for Claude

Read `docs/how-it-works.md` first for the architecture rationale (`README.md` is now the short
version, with the detail split across `docs/`). This file covers things that are easy to get wrong
when editing.

## Commands

```bash
npm run dev            # API :3901 + Vite :5173 (proxies /api)
npm run typecheck      # shared build + tsc --noEmit on server and web
npm run build          # full production build
npm run db:migrate     # apply migrations manually (the server also does this on boot)
npm test -w @newsletarr/server   # node:test, TZ-pinned — period math and the template engine
```

Native modules (`better-sqlite3`, `sharp`) need install scripts approved:
`npm approve-scripts better-sqlite3 && npm approve-scripts sharp && npm install`.

After **any Node major upgrade**, both need rebuilding or the server dies at boot with
`ERR_DLOPEN_FAILED` / `NODE_MODULE_VERSION` mismatch: `npm rebuild better-sqlite3 sharp`.

Same trap in Docker, where it surfaces as a *build* failure: the image has no Python or compiler on
purpose, so `better-sqlite3` must have a prebuild for the image's **Node major *and* libc** or
`npm install` falls through to `node-gyp` and the build dies. `better-sqlite3@11` has no Node 24
prebuild, which is why the pin is `^12.11.1`; the image is Alpine, so the asset that has to exist is
`node-v137-linuxmusl-<arch>` (and `@img/sharp-linuxmusl-<arch>` for sharp). Bumping the `node:` tag
or either native dep means checking both prebuild lists first — for **both** arches, since one
missing musl build fails the whole multi-arch push. Version
numbers in the root `allowScripts` map are exact — bumping either native dep without updating its
entry means npm silently skips the install script and the addon never gets a binary.

`.github/workflows/ci.yml` gates every push on `npm ci && typecheck && test`, then publishes
`ghcr.io/muhdzakiy24/newsletarr` — `:dev` from `staging`, `:stable` from `main`, semver + `:latest`
from a `v*` tag, `:sha-<short>` always. Images are amd64 + arm64, so **a Dockerfile step that only
works on one architecture fails the whole push**; a local `docker buildx build --platform linux/arm64`
needs binfmt registered first (`docker run --privileged --rm tonistiigi/binfmt --install arm64`).
Pull requests build amd64 only and push nothing.

Running the server needs `APP_SECRET`, which normally comes from `.env` at the repo root. `env.ts`
loads it via Node's `process.loadEnvFile` (no `dotenv`) and finds it by **walking up from the cwd** —
necessary because npm runs a workspace script with `apps/server` as the cwd. Real environment
variables take precedence over the file. `ENV_FILE` overrides the path.

For the same reason a **relative `DATA_DIR` is anchored to the `.env` directory, not the cwd**.
Anchoring it to the cwd puts the database in `apps/server/data` under `npm run dev` and in `./data`
when launched from the root — one install, two databases, and a very confusing bug report.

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
- **Two hardcoded strings are key-derivation inputs, not labels.** The scrypt salt in
  `crypto/secrets.ts` (`'newsletarr:secretbox:v1'`) and the `VERSION` envelope prefix. Editing either
  makes every stored credential undecryptable. Rename only with a version bump and a re-entry path.
  `env.ts`'s `dbPath` is the same class of trap: changing the filename orphans an existing database
  instead of erroring.
- **New `/api` routes are private by default.** `PUBLIC_ROUTES` in `app.ts` is an explicit allow-list
  checked in an `onRequest` hook. Adding a route means it requires a session unless you add it there —
  which is the intended direction of the mistake. `req.user` is set on every request.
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

**Jellystat (`connectors/jellystat.ts`).** Paths came off a live **1.1.11** `/swagger/` document (the
spec is inlined in `swagger-ui-init.js`, not served as `swagger.json`); the response shapes were then
verified against a running 1.1.11 instance, because the spec is swagger-autogen output and carries
**no response schemas**. Traps:

- Statistics live under `/stats`, not `/api` — only `getItemHistory` and `getLibraries` are `/api`.
  Body params are lower-case (`libraryid`, `itemid`). Readers tolerate both a bare array and a
  `{ results }` envelope.
- Auth runs before routing **only when unauthenticated**: with no token every path answers 401, which
  is what once made path-probing look impossible. With a valid token a wrong path answers 404, and a
  wrong token answers 403.
- In a playback row, `NowPlayingItemId` is the **series or movie** id and `EpisodeId` is a different
  item, not an alternative spelling. `media_items` caches no episodes, so only `NowPlayingItemId` and
  `SeasonId` can ever match — and crediting a play to the season is the only way a season row ever
  gets a play count.
- `getLibraryLastPlayed.LastPlayed` is a Postgres **interval** (an age, not a timestamp), and the
  endpoint returns one row per episode *per user*, unordered. Convert against `now` and keep the max.
- `playbackAggregates()` reads at least 90 days whatever `sinceDays` says, so `plays30d`/`plays90d`
  keep their meaning; only `playsInWindow` follows `sinceDays`. Lifetime counts come from
  `libraryPlayTotals()` (`times_played`), not from counting log rows.

**Auth (`auth/*`, `routes/auth.ts`).** Passwords use **Node's built-in scrypt on purpose** — do not
swap in argon2 or bcrypt, both are native addons and a Node upgrade that breaks the login path locks
you out of the app. Sessions store `sha256(token)`, never the token. Cookie `secure` is computed
per-request from `req.protocol`; hardcoding `true` breaks plain-HTTP LAN installs silently. The
single-admin invariant is enforced by the `singleton` column in migration 0002, so `POST
/api/setup/admin` racing itself fails at the database rather than creating a second account.

**Issue assembly (`services/issue.ts`).** `renderIssue()` is called by both the preview endpoint and
`publishIssue()` — that shared call is the entire basis for "preview == what ships", so never add a
publish-only branch inside it. Traps:

- **Periods are local-time, end-exclusive `[start, end)`** (`services/period.ts`). `TZ` from `.env`
  is already applied to the process by `loadEnvFile`, so plain `Date` component math is correct;
  don't reach for a date library. The ISO week number comes off the week's **Thursday** (`+3` from
  the Monday-based day index, not `+4`) — get that wrong and only the year-boundary week is wrong,
  which is exactly the bug nobody notices until January. `newsletter.test.ts` pins it.
- **`{{periodLabel}}`, not `{{monthName}} {{year}}`.** The month tokens still exist, but a template
  using them reads as a lie under a weekly cadence. Migration 0004 rewrote the seeded templates that
  no human had edited (`updated_at = created_at`); anything edited was deliberately left alone.
- **Idempotency is `targetId:periodKey`** on a UNIQUE column, so a double-click loses at the database.
  A resend reuses the messages already on Discord whenever the prior attempt was `failed` or
  `publishing` — a publish that died on message 2 of 3 must not repost message 1.
- **`approved → announced` happens only in `publishIssue`**, in the same transaction that marks the
  issue published. It is the gate the whole deletion design rests on; nothing else may set it.
- The template engine (`render/template.ts`) treats `0` and `''` as absent in `{{#token}}` blocks,
  and conditional blocks **do not nest**.

**Removal state machine (`shared/retention.ts`).** `candidate → approved → announced → executing →
removed`, with `spared` and `failed` as exits. `EXECUTABLE_FROM` is deliberately just `['announced']`.

**Deletion (`services/executor.ts`).** The whole gate is one `UPDATE ... WHERE` in `claim()` — state,
`remove_after`, and the `announced_at + min_notice_days` arithmetic are all checked in the statement
that performs the transition, so nothing can validate a stale read and then delete. `changes === 0`
means "someone else got it, or the gate does not hold"; either way the caller must not delete. Traps:

- **A season must never route to Sonarr.** There is no delete-one-season endpoint —
  `DELETE /api/v3/series/{id}` removes the entire show. `routeFor()` sends seasons to Jellyfin or
  nowhere, and `retention.test.ts` pins it.
- **A dry run must not transition anything.** It reports the plan and returns; moving a row would
  consume a removal that a later real run should still act on.
- **Unknown fields never satisfy a filter** (`matchesFilter`). A null added-date, rating or size
  answers "no", because the permissive reading turns missing metadata into a deletion.
- **`scanForCandidates` refuses to run until playback stats exist.** On a never-synced database every
  item reads as unwatched, which would make the entire library a candidate in one pass.
- `syncPlayStats` writes an explicit zero row for every item — that is what lets "we know it has no
  plays" be distinguishable from "we have never looked".
- **`media_items.collections_json` is nullable on purpose.** NULL means "never looked", `'[]'` means
  "looked, in no collection" — the same distinction `play_stats` buys with an explicit zero row. A
  rule carrying `excludeCollections` therefore skips any item reading NULL, because collapsing the
  two would make an unsynced install look like nothing is shielded. `syncJellyfinLibrary` omits the
  column entirely when the box-set read fails, so a Jellyfin hiccup cannot overwrite membership with
  "in nothing".
- **"Protect this library" goes through `protectLibraryFilter` (`shared/retention.ts`), not a
  hand-built rule.** A protect rule is evaluated by the same `matchesFilter` as a suggest rule, so the
  schema defaults would shield only items older than 180 days and unplayed for 90 — a shield with
  holes in exactly the shape of the thing it is protecting against. `retention.test.ts` pins it.

`npm test` runs against `DATA_DIR=./.test-data`, never the real database. `executor.db.test.ts`
exercises the claim statement against real SQL; `retention.test.ts` pins the pure gate logic.

**Upcoming (`services/upcoming.ts`).** *arr calendars → `upcoming_items`, upserted on
`UNIQUE(source, source_id)`; `collectUpcoming()` in `issue.ts` reads it and does the season
collapsing, so this service knows nothing about periods. Traps:

- **Only sources that answered get pruned.** Stale rows are deleted by `refreshed_at < now` scoped to
  the sources that returned a calendar — pruning unconditionally would let a Sonarr outage empty
  every TV row and render "nothing coming" as if that were true.
- **A movie carries up to three dates and the calendar returns it if any of them is in the window.**
  `movieRelease()` takes the first at or after `from`, so a film in cinemas since spring announces on
  its digital date. Falling back to the *latest* known date, not the earliest, keeps a long-released
  film out of the next period.
- **`hasFile` rows are skipped** on both sides — already downloaded belongs in **New**, not Coming.
- The Jellyseerr join is on `tmdbId`/`tvdbId` (the only ids both sides carry) and only
  pending/approved requests credit a requester. Jellyseerr being down costs `{{requestedBy}}`, not
  the section.

**Scheduling (`publishScheduled` in `services/issue.ts`, `scheduleReached` in `services/period.ts`).**
The schedule is five columns on `discord_targets`, not a queue of future issues. Traps:

- **`scheduleReached` uses `>=` on the day, not `===`.** That is the catch-up: a fire missed to
  downtime happens at the same hour the next day, and stops once the period rolls over so a stale
  issue can never publish for a month that ended. The same `true` drives the daily edit-in-place
  refresh, which is why `publishScheduled` always asks for **`mode: 'update'`** — `publishIssue` is
  already create-or-update, so one call covers the first send and every refresh after it.
- **`issues.scheduled_for` and the `scheduled` state stay unwritten on purpose.** Inserting a row in
  advance would consume `targetId:periodKey` *before* the publish, and the entire double-fire guard is
  that the INSERT races. The columns stay because dropping one in SQLite is a table rebuild.
- **One hourly cron (`5 * * * *`) reading targets fresh**, not a `Cron` per target: targets are created
  and edited at runtime, so per-target crons would need registration, re-registration and disposal.
- A `statusCode === 400` from `publishIssue` is `skipped`, not `failed` — an empty period on day one or
  a target with no webhook is a state that time may fix, and a red job run would cry wolf nightly.
- **Changing a target's cadence mid-period orphans the current post.** The period key it was published
  under no longer exists, so it stays up, unedited, forever.

## Not yet built

Every README milestone is shipped. The live gaps are the ones listed under **Known gaps** there —
notably no Jellyfin `UserData` fallback for play statistics (retention still hard-depends on
Jellystat), and one hour / one day / one timezone per schedule.
