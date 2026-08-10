# API reference

[← README](../README.md) · [How it works](how-it-works.md)

Every route under `/api` requires a session cookie **unless it is on the explicit allow-list** — a
new route is private by mistake rather than public by mistake. The public ones are marked below.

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
| `GET/POST/PATCH/DELETE` | `/api/discord/targets` | Channels and the schedule they publish on. Webhook URLs encrypted at rest, never returned |
| `POST` | `/api/discord/targets/:id/hello` | Posts a throwaway message to confirm the wiring |
| `GET` | `/api/library` | Search, filter, sort; joins playback stats |
| `POST` | `/api/library/sync` | Pull from Jellyfin (idempotent; soft-deletes vanished items) |
| `POST` | `/api/render/collage` | The preview pane's endpoint — same code path publishing uses |
| `GET/PUT` | `/api/templates`, `/api/templates/:id` | Save returns `warnings` for tokens nothing will fill |
| `GET` | `/api/newsletter/period` | What a cadence + anchor resolves to, in server-local time |
| `POST` | `/api/newsletter/preview` | Renders an issue without sending it |
| `POST` | `/api/newsletter/send` | Publishes. `mode: "update"` edits the existing post in place |
| `POST` | `/api/newsletter/upcoming/sync` | Refresh the \*arr calendars now instead of at 05:30 |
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

Request and response shapes are Zod schemas in `packages/shared`, shared by the server and the web
app so the preview pane and the send path cannot drift apart.
