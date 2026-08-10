# Installation

[← README](../README.md) · [Configuration](configuration.md) · [Development](development.md)

## Requirements

- Docker, for the quick start below — or Node 22+ (developed on 24, currently running on 25) to
  [run from source](development.md)
- A Jellyfin server and an API key — the only required connection

Optional, each adding exactly one capability:

| Service | Adds |
| --- | --- |
| **Jellystat** | Durable playback history — the input to every retention rule. Jellyfin's own `UserData` is per-user, reset-prone and keeps no history, so this is what makes curation trustworthy. |
| **Radarr / Sonarr** | Real release and air dates for "Upcoming", plus gated delete execution. |
| **Jellyseerr** | The "people actually asked for this" signal on Upcoming. |
| **TMDB** | Cleaner posters, which matters when ten sit side by side in a collage. |

## Docker

No clone, no toolchain, no registry login — the image is public:

```bash
curl -O https://raw.githubusercontent.com/muhdzakiy24/newsletarr/main/docker-compose.yml

# APP_SECRET is required — it encrypts every stored credential
echo "APP_SECRET=$(openssl rand -base64 48)" > .env
echo "TZ=Asia/Jakarta" >> .env

docker compose up -d
```

Then open <http://localhost:3901>.

`TZ` matters: every period boundary is evaluated in local time, and the cron schedules honour it too.
See [Configuration](configuration.md) for the rest of the variables.

## First run

On a fresh database you land in the **setup wizard**: create the admin account, connect Jellyfin,
optionally add the other services and a first Discord webhook, done.

After that the top tabs are the things you *do* — **Library** → **Collage** → **Newsletters** →
**Leaving queue** — and everything you set up once lives under **Settings**: connections, channels,
templates, the publishing schedule and your password.

## Data and backups

SQLite, the poster cache and rendered collages live in the `newsletarr-data` volume:

```bash
docker run --rm -v newsletarr-data:/d -v "$PWD":/out alpine tar czf /out/newsletarr.tgz -C /d .
```

If you would rather keep the data in a directory you can see, create it **before** the first `up` —
the container runs as uid 1000, and Docker creates a missing bind-mount source as root, which the
container then cannot write:

```bash
mkdir data && sudo chown 1000:1000 data     # then swap the volume line for ./data:/data
```

## Image tags

| Tag | Built from | Use it when |
| --- | --- | --- |
| `stable` | `main` | Default. What compose pulls unless you say otherwise. |
| `dev` | `staging` | You want the next milestone early. Set `TAG=dev` in `.env`. |
| `1.2.3`, `1.2`, `latest` | a `v*` git tag | You want to pin a release. |
| `sha-<short>` | every push | You want to pin one exact commit. |

All tags are `linux/amd64` + `linux/arm64`, published by CI only after `typecheck` and the test suite
pass.

## Upgrading

```bash
docker compose pull && docker compose up -d
```

Migrations run on boot, inside a transaction each, and are forward-only.
