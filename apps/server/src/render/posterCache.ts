import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { env } from '../env.js'
import { connectors } from '../connectors/registry.js'

export interface PosterSource {
  jellyfinId: string
  posterTag: string | null
  tmdbId: string | null
  kind: 'movie' | 'series' | 'season'
}

const MAX_HEIGHT = 750

function cacheKey(src: PosterSource, provider: string): string {
  const h = createHash('sha256')
    .update([provider, src.jellyfinId, src.posterTag ?? '', src.tmdbId ?? '', MAX_HEIGHT].join('|'))
    .digest('hex')
    .slice(0, 24)
  return `${provider}-${h}.img`
}

async function readCache(file: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(path.join(env.dirs.posters, file))
  } catch {
    return null
  }
}

async function writeCache(file: string, buf: Buffer): Promise<void> {
  // Write-then-rename so a crash mid-write cannot leave a truncated poster cached.
  const target = path.join(env.dirs.posters, file)
  const tmp = `${target}.${process.pid}.tmp`
  await fs.writeFile(tmp, buf)
  await fs.rename(tmp, target)
}

/**
 * Resolves poster bytes for an item, preferring TMDB artwork (cleaner for a
 * grid) and falling back to Jellyfin's own image. Returns null when neither
 * has one, so the collage can draw a titled placeholder instead.
 */
export async function getPoster(src: PosterSource): Promise<Buffer | null> {
  const tmdb = src.tmdbId ? connectors.get('tmdb') : null
  if (tmdb && src.tmdbId) {
    const file = cacheKey(src, 'tmdb')
    const cached = await readCache(file)
    if (cached) return cached
    try {
      const posterPath = await tmdb.posterPath(src.kind === 'movie' ? 'movie' : 'tv', src.tmdbId)
      if (posterPath) {
        const res = await tmdb.fetchPoster(posterPath, 'w500')
        if (res) {
          await writeCache(file, res.buffer)
          return res.buffer
        }
      }
    } catch {
      // Fall through to Jellyfin rather than failing the whole render.
    }
  }

  const jellyfin = connectors.get('jellyfin')
  if (!jellyfin) return null
  const file = cacheKey(src, 'jellyfin')
  const cached = await readCache(file)
  if (cached) return cached
  try {
    const res = await jellyfin.fetchPoster(src.jellyfinId, src.posterTag, MAX_HEIGHT)
    if (!res) return null
    await writeCache(file, res.buffer)
    return res.buffer
  } catch {
    return null
  }
}

/** Removes cached posters not touched in `days`. Called by the nightly maintenance job. */
export async function pruneposterCache(days = 60, now = Date.now()): Promise<number> {
  const cutoff = now - days * 86_400_000
  let removed = 0
  const entries = await fs.readdir(env.dirs.posters).catch(() => [] as string[])
  for (const entry of entries) {
    const full = path.join(env.dirs.posters, entry)
    const stat = await fs.stat(full).catch(() => null)
    if (stat && stat.mtimeMs < cutoff) {
      await fs.unlink(full).catch(() => {})
      removed++
    }
  }
  return removed
}
