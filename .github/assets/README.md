# README assets

Images the root `README.md` links to. Nothing here ships in the Docker image — `.dockerignore`
excludes `.github` — so screenshots can be as large as they need to be without slowing a build.

## Names the README expects

Keep these exact names. A link in a README outlives the file it points at, and a rename breaks every
fork, every issue thread and every mirror that already rendered it.

| File | What it is | Size |
| --- | --- | --- |
| `logo.svg` | Source logo, if there is a vector one | — |
| `logo.png` | Logo, transparent background | 512×512 |
| `banner.png` | Wide header image. Doubles as the GitHub **social preview** (Settings → General) | 1280×640 |
| `screenshot-newsletter.png` | The Newsletters tab, preview pane showing an issue | 1440×900 |
| `screenshot-library.png` | The Library tab, seasons grouped under a series | 1440×900 |
| `screenshot-collage.png` | The Collage tab with a rendered grid | 1440×900 |
| `screenshot-retention.png` | The Retention tab, curation queue with candidates | 1440×900 |
| `screenshot-settings.png` | The Settings tab, connections showing green probes | 1440×900 |

One browser width for every screenshot, or the README turns into a ransom note. The UI is dark, so
they read the same in GitHub's light and dark themes — no `<picture>` dance needed.

**Scrub before committing.** Screenshots of this app show a real library: API keys are redacted by
the server, but webhook URLs, Jellyfin hostnames, real titles and real usernames are not. A PNG in
git history is forever.

## Referencing them

Relative paths, not `raw.githubusercontent.com` URLs — relative links keep working on forks and in
offline clones.

```markdown
<p align="center">
  <img src=".github/assets/logo.png" alt="Newsletarr" width="128">
</p>

![The Newsletters tab](.github/assets/screenshot-newsletter.png)
```

Width control needs HTML; markdown image syntax has no size argument:

```markdown
<img src=".github/assets/screenshot-retention.png" alt="Curation queue" width="720">
```
