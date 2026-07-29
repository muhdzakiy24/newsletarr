# Newsletarr

A Netflix-style newsletter bot for Jellyfin, posted to Discord on whatever cadence you want —
**New**, **Leaving**, and **Upcoming** — plus a curation queue that turns Jellystat playback data
into "nobody has watched this in nine months, should it go?"

Named to sit alongside Radarr, Sonarr and the rest of the \*arr shelf. It talks to all of them.

> **Provenance.** This was created by Opus 5 in Claude Code, because the user doesn't know how to
> make this on his own.
>
> In fairness to him, he knew exactly what he wanted, which is most of the job: one collage per
> section instead of forty embeds, deletion gated behind a newsletter that already warned people,
> GPL-3.0 because that's what the rest of the shelf uses. He also picked the port — 3901, a Hatsune
> Miku reference — which is the single most human decision in this entire repository and, notably,
> the one thing here that no amount of reasoning could have derived.
>
> In fairness to me, I wrote the other 5,000 lines, found the Swagger spec his own instance was
> hiding in a JavaScript bundle, and talked myself out of renaming a scrypt salt that would have
> quietly bricked every stored credential. I also refuse to take responsibility for the entire
> version history being one commit called `first commit`.
>
> Read the rest of this file with that in mind. It is unusually well-documented for a project whose
> author has not yet read all of it.

Status: **milestones 3, 4, 5 and 6 complete** (see [Roadmap](#roadmap)). Connections, library sync,
the collage renderer, Discord delivery, single-admin auth, newsletter assembly with a live preview and
a manual send, a schedule per channel, the retention queue with gated deletion, and the Upcoming feed
all work. Library browser polish (milestone 2) is what is left.

---

## The two halves

**Publishing.** Assemble a periodic digest of what landed on the server, what is about to leave, and
what is coming — render it as Discord embeds with poster collages, and post it on a schedule. Weekly
for a busy server, monthly for a quiet one.

**Curation.** Jellystat knows what nobody has played in months. Nothing upstream will act on that,
so this app keeps a `removals` table with an explicit `remove_after` per item, populated by rules
over playback statistics and gated behind human approval. The two halves meet at the "Leaving"
section: an item cannot be deleted until the newsletter has warned people it is going.

## Why it is built this way

Three decisions shape everything else.

**Nothing upstream knows what is "leaving".** Jellyfin has no expiry concept, and neither do
Jellyseerr, Radarr or Sonarr. So this app owns that data, and that is the reason the web UI exists —
approving a deletion is a human decision that needs somewhere to happen.

**One collage per section, not one embed per title.** A 40-title issue would blow past Discord's
10-embeds-per-message cap. Instead each section renders a single poster grid, so the whole newsletter
is 3 embeds. Collages are composited server-side with `sharp` and uploaded as multipart
attachments referenced via `attachment://` — embedding a Jellyfin image URL directly renders blank
for anyone whose server is not publicly reachable by Discord's CDN.

**Webhooks, not a gateway bot.** Newsletters are outbound-only, so there is no need for intents or a
persistent connection, and webhooks can still `PATCH` their own past messages — which is what lets a
"New this week" post grow in place as the week goes on. Plain webhooks *cannot* send buttons or
components; if that is ever wanted, implement `DiscordPublisher` a second time and nothing else
changes.

## Safety rails around deletion

Deletion is opt-in at three separate levels, because the failure mode is losing media.

1. `DELETE_DRY_RUN=true` (the default) blocks execution globally — everything is announced and
   logged, nothing is deleted.
2. An item cannot be executed until a human has approved it, moving it `candidate → approved`.
3. An item cannot be executed until it has appeared in a **published** "Leaving" issue, and
   `remove_after` is at least `minNoticeDays` after that publication. This is enforced in the
   database, not just the UI — nobody should see a title in the newsletter and find it gone the next
   day.

Every consequential action lands in `audit_log`, including logins and failed login attempts.

## Authentication

One admin account, created by the setup wizard on first run. No roles, no invite flow, no password
reset — this is a single-operator self-hosted app, and "exactly one user" is a database invariant
(a `UNIQUE` column CHECK-constrained to a constant), not a convention.

- Passwords are hashed with **scrypt from Node core**, not argon2 or bcrypt. Both of those are native
  addons, and this project already ships two whose prebuilds break on Node major upgrades — a third
  one guarding *login* would mean a Node bump locks you out of your own app.
- Sessions are httpOnly `SameSite=Lax` cookies. The database stores only the SHA-256 of the token, so
  a leaked database file cannot be replayed as a live session. `secure` is set per-request from the
  (proxy-aware) protocol, because hardcoding it would silently break plain-HTTP LAN installs.
- Every route under `/api` is closed unless it is on an explicit allow-list, so a new route is private
  by mistake rather than public by mistake. `/api/health` is the one exception — the container
  healthcheck needs it — and it returns liveness only until you sign in.
- Login is throttled per IP: five free attempts, then exponential backoff.

Changing `APP_SECRET` does not invalidate passwords or sessions, only stored connection secrets.

## Requirements

- Docker, for the quick start below — or Node 22+ (developed on 24, currently running on 25) to run
  from source
- A Jellyfin server and an API key — the only required connection

Running from source, `better-sqlite3` and `sharp` are native addons, so **after any Node major
upgrade** run `npm rebuild better-sqlite3 sharp` — otherwise the server exits at boot with
`ERR_DLOPEN_FAILED` and a `NODE_MODULE_VERSION` mismatch. The image sidesteps this entirely.

Optional, each adding exactly one capability:

| Service | Adds |
| --- | --- |
| **Jellystat** | Durable playback history — the input to every retention rule. Jellyfin's own `UserData` is per-user, reset-prone and keeps no history, so this is what makes curation trustworthy. Falls back to `UserData` when absent. |
| **Radarr / Sonarr** | Real release and air dates for "Upcoming", plus gated delete execution. |
| **Jellyseerr** | The "people actually asked for this" signal on Upcoming. |
| **TMDB** | Cleaner posters, which matters when ten sit side by side in a collage. |

## Quick start

No clone, no toolchain, no registry login — the image is public:

```bash
curl -O https://raw.githubusercontent.com/muhdzakiy24/newsletarr/main/docker-compose.yml

# APP_SECRET is required — it encrypts every stored credential
echo "APP_SECRET=$(openssl rand -base64 48)" > .env
echo "TZ=Asia/Jakarta" >> .env

docker compose up -d
```

Then open <http://localhost:3901>.

On a fresh database you land in the **setup wizard**: create the admin account, connect Jellyfin,
optionally add the other services and a first Discord webhook, done. After that the top tabs are the
things you *do* — **Library** → **Collage** → **Newsletters** → **Leaving queue** — and everything you
set up once lives under **Settings**: connections, channels, templates, the publishing schedule and
your password.

`TZ` matters: every period boundary is evaluated in local time, and the cron schedules honour it too.

SQLite, the poster cache and rendered collages live in the `newsletarr-data` volume — back it up with
`docker run --rm -v newsletarr-data:/d -v "$PWD":/out alpine tar czf /out/newsletarr.tgz -C /d .`

If you would rather keep the data in a directory you can see, create it **before** the first
`up` — the container runs as uid 1000, and Docker creates a missing bind-mount source as root, which
the container then cannot write:

```bash
mkdir data && sudo chown 1000:1000 data     # then swap the volume line for ./data:/data
```

### Image tags

| Tag | Built from | Use it when |
| --- | --- | --- |
| `stable` | `main` | Default. What compose pulls unless you say otherwise. |
| `dev` | `staging` | You want the next milestone early. Set `TAG=dev` in `.env`. |
| `1.2.3`, `1.2`, `latest` | a `v*` git tag | You want to pin a release. |
| `sha-<short>` | every push | You want to pin one exact commit. |

All tags are `linux/amd64` + `linux/arm64`, published by CI only after `typecheck` and the test suite
pass. Upgrading is `docker compose pull && docker compose up -d`; migrations run on boot.

## Development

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

To run the working tree as a container instead of the published image:

```bash
docker compose -f docker-compose-dev.yml up -d --build
```

That builds `newsletarr:local` rather than retagging a GHCR name, so a local build can never be
mistaken for a published one.

`.env` is read automatically. The server locates it by walking up from its working directory, because
npm runs a workspace script with that workspace as the cwd while `.env` lives at the repo root — so
`.env` is found whichever way you launch. Set `ENV_FILE` to override the location. Real environment
variables always win over the file, which is what keeps docker-compose authoritative. Loading uses
Node's own `process.loadEnvFile`, so there is no `dotenv` dependency.

A relative `DATA_DIR` is resolved against the directory holding `.env`, not the cwd — otherwise
`npm run dev` and a launch from the repo root would quietly use two different databases.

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
  services/          Library sync, job runner, audit log.
  scheduler/         In-process cron (croner), TZ-aware.
  migrations/        Hand-written forward-only SQL. Source of truth for DDL.
apps/web/            Vite + React + Tailwind SPA, served by the API in production.
```

`apps/server/src/db/schema.ts` is the Drizzle query layer; `migrations/*.sql` is the schema of
record. Keep them in sync when adding columns.

## API

Everything except the four rows marked *public* requires a session cookie.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/auth/state` | *Public.* The SPA's first call — drives wizard vs login vs app |
| `POST` | `/api/setup/admin` | *Public while no admin exists*, then `409` forever |
| `POST` | `/api/auth/login` | *Public.* Throttled per IP; generic error on purpose |
| `POST` | `/api/auth/logout` | *Public* (clearing a cookie needs no proof) |
| `POST` | `/api/auth/password` | Changes the password and revokes every other session |
| `POST` | `/api/setup/complete` | Dismisses the wizard |
| `GET` | `/api/health` | *Public.* Liveness only when anonymous; full report once signed in. Healthy = every *required* connection configured, enabled and last checked OK |
| `GET` | `/api/connections` | Includes per-kind metadata and required/optional flags |
| `PUT` | `/api/connections/:kind` | Omitting `secret` keeps the stored one |
| `POST` | `/api/connections/:kind/test` | Accepts unsaved values, so Test works before Save |
| `GET/POST/PATCH/DELETE` | `/api/discord/targets` | Webhook URLs encrypted at rest, never returned |
| `POST` | `/api/discord/targets/:id/hello` | Posts a throwaway message to confirm the wiring |
| `GET` | `/api/library` | Search, filter, sort; joins playback stats |
| `POST` | `/api/library/sync` | Pull from Jellyfin (idempotent; soft-deletes vanished items) |
| `POST` | `/api/render/collage` | The preview pane's endpoint — same code path publishing uses |
| `GET/PUT` | `/api/templates`, `/api/templates/:id` | Save returns `warnings` for tokens nothing will fill |
| `GET` | `/api/newsletter/period` | What a cadence + anchor resolves to, in server-local time |
| `POST` | `/api/newsletter/preview` | Renders an issue without sending it |
| `POST` | `/api/newsletter/send` | Publishes. `mode: "update"` edits the existing post in place |
| `GET/PATCH` | `/api/discord/targets`, `/api/discord/targets/:id` | Channels, and the schedule they publish on |
| `GET` | `/api/issues` | Publish history with per-section counts |
| `GET` | `/api/jobs`, `/api/audit` | Why the last issue did or did not go out |
| `GET/POST/PUT/DELETE` | `/api/retention/rules` | Retention rules; `protect` rules shield items from `suggest` rules |
| `POST` | `/api/retention/sync-stats` | Pull playback history from Jellystat — the input to every rule |
| `POST` | `/api/retention/scan` | Evaluate rules into `candidate` removals. `409` until stats have synced once |
| `GET` | `/api/removals` | The curation queue, filterable by state |
| `POST` | `/api/removals/:id/approve` | `candidate → approved`, with `graceDays` or an explicit `removeAfter` |
| `POST` | `/api/removals/:id/spare` | Keeps the item — permanently, or for `days` |
| `POST` | `/api/removals/:id/retry` | Puts a `failed` removal back to `announced`; every gate is re-checked |
| `GET` | `/api/retention/plan` | Read-only: what would be deleted, and what is blocking each one |
| `POST` | `/api/retention/execute` | Runs the executor. Gated; a no-op while `DELETE_DRY_RUN` is on |

## Roadmap

- [x] **1 — Scaffold + connections.** Encrypted credential store, per-service probes, health,
      Docker, migrations, scheduler, audit/job logging.
- [x] **1b — Collage renderer.** Content-addressed poster grids with badges, "+N more" overflow,
      placeholder tiles, and automatic re-encoding under Discord's 8 MB cap.
- [x] **1c — Auth + setup wizard.** Single admin, scrypt passwords, hashed session cookies,
      allow-listed API, and a first-run wizard covering admin → Jellyfin → optional services →
      Discord.
- [x] **2 — Library browser polish.** Episode→season rollup in the UI, and Jellyfin collection
      membership cached per item so `excludeCollections` is a working shield — an item whose
      membership has not synced yet is skipped rather than assumed unshielded.
- [x] **3 — Template engine + preview + manual send.** `{{token}}` interpolation against a typed
      context, live Discord-accurate preview, weekly or monthly cadence, and a manual send that is
      idempotent per target+period.
- [x] **4 — Scheduling.** A schedule per Discord target — cadence, day and hour — published by one
      hourly tick, then edited in place daily as the period fills up. A fire missed to downtime
      catches up at the same hour the next day and expires when the period does.
- [x] **5 — Retention rules + curation queue.** Jellystat-driven candidates, approval with grace
      period or explicit date, gated execution via \*arr.
- [x] **6 — Upcoming.** Sonarr/Radarr calendars joined to Jellyseerr requests on tmdbId/tvdbId,
      refreshed daily at 05:30 or on demand via `POST /api/newsletter/upcoming/sync`.

## Known gaps

- **A schedule is one hour, one day, one timezone.** Minute-level times, several sends per period and
  per-target timezones are all absent; period boundaries follow the install's `TZ`. Changing a
  target's cadence mid-period leaves the already-published post up and unedited, because the period
  key it was published under no longer exists.
- **Jellystat response *shapes* are still unverified**, though the paths no longer are. `PATHS` in
  `connectors/jellystat.ts` was read off a live Jellystat **1.1.11** Swagger document, so the routes,
  the `x-api-token` header and the (lower-case) body parameter names are confirmed. What the document
  does *not* carry is response schemas — it is generated by `swagger-autogen`, which emits none — so
  the field names the aggregator reads (`NowPlayingItemId`, `ActivityDateInserted`, …) are still
  inferred and tolerated rather than known. `JellystatConnector.raw()` is there for confirming them
  against your instance.
- **Do not expose port 3901 to the internet.** There is auth now, but it has not been through a
  security review, there is no rate limit beyond the login throttle, and there is no password reset.
  Behind a reverse proxy or on the LAN is the intended deployment.
- **A collection shield is only as fresh as the last library sync.** Membership is cached per item by
  `sync:jellyfin`, and an item the sync has never covered is *skipped* by any rule carrying
  `excludeCollections` — the scan says how many. So a title added to "Keep Forever" today is
  shielded from tonight's scan, but a title added to the library today is not a candidate until the
  next sync either way. Collections are matched by **name**: renaming one in Jellyfin breaks the
  shield, exactly as renaming a genre would.
- **Retention needs Jellystat.** There is no Jellyfin `UserData` fallback for play statistics yet;
  `POST /api/retention/scan` refuses to run until statistics have been synced at least once, because
  on a never-synced database every title reads as unwatched and the whole library becomes a candidate.

## License

[GPL-3.0-or-later](LICENSE) — the same license Radarr, Sonarr, Lidarr and Prowlarr use, which is the
shelf this is named for. Fork it, change it, run it; if you distribute a modified version, ship the
source too.
