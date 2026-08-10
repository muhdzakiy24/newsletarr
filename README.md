<p align="center">
  <img src=".github/assets/banner.png" alt="Newsletarr" width="640">
</p>

<p align="center">
  <a href="https://github.com/muhdzakiy24/newsletarr/actions/workflows/ci.yml"><img src="https://github.com/muhdzakiy24/newsletarr/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/muhdzakiy24/newsletarr/pkgs/container/newsletarr"><img src="https://img.shields.io/badge/ghcr.io-amd64%20%2B%20arm64-2496ED?logo=docker&logoColor=white" alt="Container image"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-blue" alt="GPL-3.0-or-later"></a>
</p>

<p align="center">
  A Netflix-style newsletter bot for Jellyfin, posted to Discord — <b>New</b>, <b>Leaving</b> and
  <b>Upcoming</b> — plus a curation queue that turns playback history into<br>
  <i>"nobody has watched this in nine months, should it go?"</i>
</p>

![The Newsletters tab: cadence on the left, a Discord-accurate preview on the right](.github/assets/screenshot-newsletter.png)

## What it does

- **Publishes** a digest of what landed, what is leaving and what is coming — weekly or monthly, on a
  schedule, per Discord channel. One poster collage per section, so a 40-title issue is 3 embeds
  instead of 40. Once posted, it keeps editing itself in place as the period fills up.
- **Curates.** Rules over Jellystat playback history propose removals; you approve them in a queue.
  Radarr, Sonarr or Jellyfin does the actual deleting.
- **Never deletes anything the newsletter has not announced first.** That gate is enforced in SQL,
  not in the UI.

## Quick start

No clone, no toolchain, no registry login — the image is public:

```bash
curl -O https://raw.githubusercontent.com/muhdzakiy24/newsletarr/main/docker-compose.yml

# APP_SECRET is required — it encrypts every stored credential
echo "APP_SECRET=$(openssl rand -base64 48)" > .env
echo "TZ=Asia/Jakarta" >> .env

docker compose up -d
```

Open <http://localhost:3901> and the setup wizard takes it from there: admin account → Jellyfin →
optional services → a first Discord webhook. You need a Jellyfin server and an API key; everything
else is optional.

Full walkthrough, image tags and backups: **[Installation](docs/installation.md)**.

## Deleting media is opt-in, three times over

The failure mode here is losing media, so it takes three separate yeses:

1. `DELETE_DRY_RUN=true` — the default — blocks execution globally. Everything is announced and
   logged, nothing is deleted.
2. A human approves the item, moving it `candidate → approved`.
3. The item must have appeared in a **published** "Leaving" issue, with at least `minNoticeDays`
   between that post and its removal date. Nobody should read the newsletter and find the title gone
   the next morning.

Every consequential action lands in `audit_log`, including failed logins. More in
**[How it works](docs/how-it-works.md#safety-rails-around-deletion)**.

## Screenshots

<details>
<summary>Library, Collage, Leaving queue, Settings</summary>

| | |
| --- | --- |
| ![Library](.github/assets/screenshot-library.png) | ![Collage](.github/assets/screenshot-collage.png) |
| ![Leaving queue](.github/assets/screenshot-retention.png) | ![Settings](.github/assets/screenshot-settings.png) |

</details>

## Documentation

| | |
| --- | --- |
| [Installation](docs/installation.md) | Requirements, Docker, image tags, backups, upgrading |
| [Configuration](docs/configuration.md) | Environment variables, `.env` resolution, optional services, accounts |
| [How it works](docs/how-it-works.md) | The two halves, the design decisions behind them, deletion gates, auth |
| [API reference](docs/api.md) | Every `/api` route and what is public |
| [Development](docs/development.md) | Running from source, project layout, tests, migrations |
| [Roadmap and known gaps](docs/roadmap.md) | What is built, and what will bite you |

Every milestone is shipped. The honest list of what is still missing is in
[known gaps](docs/roadmap.md#known-gaps) — read it before pointing this at a library you care about.

## License

[GPL-3.0-or-later](LICENSE) — the same license Radarr, Sonarr, Lidarr and Prowlarr use, which is the
shelf this is named for. Fork it, change it, run it; if you distribute a modified version, ship the
source too.

---

<sub>Written by Claude Opus 5 in Claude Code. The human knew exactly what he wanted — one collage per
section, deletion gated behind a newsletter that already warned people, GPL-3.0 because that is what
the rest of the shelf uses — and picked port **3901**, a Hatsune Miku reference, which is the single
most human decision in this repository. [The longer version of that
story](docs/how-it-works.md#provenance).</sub>
