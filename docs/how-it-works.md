# How it works

[← README](../README.md) · [API reference](api.md) · [Roadmap and known gaps](roadmap.md)

## The two halves

**Publishing.** Assemble a periodic digest of what landed on the server, what is about to leave, and
what is coming — render it as Discord embeds with poster collages, and post it on a schedule. Weekly
for a busy server, monthly for a quiet one.

**Curation.** Jellystat knows what nobody has played in months. Nothing upstream will act on that, so
this app keeps a `removals` table with an explicit `remove_after` per item, populated by rules over
playback statistics and gated behind human approval.

The two halves meet at the "Leaving" section: an item cannot be deleted until the newsletter has
warned people it is going.

## Why it is built this way

Three decisions shape everything else.

**Nothing upstream knows what is "leaving".** Jellyfin has no expiry concept, and neither do
Jellyseerr, Radarr or Sonarr. So this app owns that data, and that is the reason the web UI exists —
approving a deletion is a human decision that needs somewhere to happen.

**One collage per section, not one embed per title.** A 40-title issue would blow past Discord's
10-embeds-per-message cap. Instead each section renders a single poster grid, so the whole newsletter
is 3 embeds. Collages are composited server-side with `sharp` and uploaded as multipart attachments
referenced via `attachment://` — embedding a Jellyfin image URL directly renders blank for anyone
whose server is not publicly reachable by Discord's CDN.

**Webhooks, not a gateway bot.** Newsletters are outbound-only, so there is no need for intents or a
persistent connection, and webhooks can still `PATCH` their own past messages — which is what lets a
"New this week" post grow in place as the week goes on. Plain webhooks *cannot* send buttons or
components; if that is ever wanted, implement `DiscordPublisher` a second time and nothing else
changes.

## Preview is what ships

The preview pane and the send path call the same `renderIssue()`. There is no publish-only branch
inside it, which is the entire basis for trusting the preview. Collage output is content-addressed —
the hash covers layout, tile order, badges and the actual poster bytes — so the grid you approved is
the grid that gets uploaded.

## Safety rails around deletion

Deletion is opt-in at three separate levels, because the failure mode is losing media.

1. `DELETE_DRY_RUN=true` (the default) blocks execution globally — everything is announced and
   logged, nothing is deleted.
2. An item cannot be executed until a human has approved it, moving it `candidate → approved`.
3. An item cannot be executed until it has appeared in a **published** "Leaving" issue, and
   `remove_after` is at least `minNoticeDays` after that publication.

That third gate is one `UPDATE ... WHERE` statement: the state, the removal date and the
`announced_at + min_notice_days` arithmetic are all checked *in the statement that performs the
transition*, so nothing can validate a stale read and then delete.

Two smaller rules that matter more than they look:

- **A season never routes to Sonarr.** There is no delete-one-season endpoint —
  `DELETE /api/v3/series/{id}` removes the entire show — so seasons route to Jellyfin or nowhere.
- **Unknown fields never satisfy a filter.** A null added-date, rating, size or collection membership
  answers "no". The permissive reading would turn missing metadata into a deletion.

Every consequential action lands in `audit_log`, including logins and failed login attempts.

## Authentication

One admin account, created by the setup wizard on first run. No roles, no invite flow, no password
reset — this is a single-operator self-hosted app, and "exactly one user" is a database invariant (a
`UNIQUE` column CHECK-constrained to a constant), not a convention.

- Passwords are hashed with **scrypt from Node core**, not argon2 or bcrypt. Both of those are native
  addons, and this project already ships two whose prebuilds break on Node major upgrades — a third
  one guarding *login* would mean a Node bump locks you out of your own app.
- Sessions are httpOnly `SameSite=Lax` cookies. The database stores only the SHA-256 of the token, so
  a leaked database file cannot be replayed as a live session. `secure` is set per-request from the
  (proxy-aware) protocol, because hardcoding it would silently break plain-HTTP LAN installs.
- Every route under `/api` is closed unless it is on an explicit allow-list, so a new route is
  private by mistake rather than public by mistake. `/api/health` is the one exception — the
  container healthcheck needs it — and it returns liveness only until you sign in.
- Login is throttled per IP: five free attempts, then exponential backoff.

## Provenance

This was created by Claude Opus 5 in Claude Code, because the user doesn't know how to make this on
his own.

In fairness to him, he knew exactly what he wanted, which is most of the job: one collage per section
instead of forty embeds, deletion gated behind a newsletter that already warned people, GPL-3.0
because that's what the rest of the shelf uses. He also picked the port — 3901, a Hatsune Miku
reference — which is the single most human decision in this entire repository and, notably, the one
thing here that no amount of reasoning could have derived.

In fairness to me, I wrote the other 5,000 lines, found the Swagger spec his own instance was hiding
in a JavaScript bundle, and talked myself out of renaming a scrypt salt that would have quietly
bricked every stored credential. I also refuse to take responsibility for the entire version history
being one commit called `first commit`.

Read the rest of these docs with that in mind. They are unusually thorough for a project whose author
has not yet read all of them.
