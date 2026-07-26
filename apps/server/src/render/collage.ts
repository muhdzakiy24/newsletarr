import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import sharp, { type OverlayOptions, type Sharp } from 'sharp'
import { DISCORD_LIMITS, type CollageLayout } from '@newsletarr/shared'
import { env } from '../env.js'

export interface CollageTile {
  /** Stable id used in the content hash. */
  id: string
  title: string
  poster: Buffer | null
  /** Small text burned into the corner, e.g. a leaving date. */
  badge?: string | null
}

export interface CollageResult {
  buffer: Buffer
  filename: string
  contentType: string
  width: number
  height: number
  hash: string
  /** Items that did not fit in columns*rows. */
  overflowCount: number
  warnings: string[]
}

const FONT_STACK = 'DejaVu Sans, Noto Sans, Liberation Sans, sans-serif'

function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, (c) =>
    c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : c === "'" ? '&apos;' : '&quot;',
  )
}

/**
 * Content-addressed so the collage the user approves in the preview pane is
 * byte-identical to the one that ships. The hash covers the layout, the tile
 * order, and the actual poster bytes.
 */
function computeHash(tiles: CollageTile[], layout: CollageLayout, overflowCount: number): string {
  const h = createHash('sha256')
  h.update(JSON.stringify(layout))
  h.update(`overflow:${overflowCount}`)
  for (const t of tiles) {
    h.update(t.id)
    h.update(t.badge ?? '')
    h.update(t.poster ? createHash('sha256').update(t.poster).digest() : Buffer.from('nposter'))
  }
  return h.digest('hex').slice(0, 32)
}

function roundedMask(w: number, h: number, r: number): Buffer {
  return Buffer.from(
    `<svg width="${w}" height="${h}"><rect x="0" y="0" width="${w}" height="${h}" rx="${r}" ry="${r}" fill="#fff"/></svg>`,
  )
}

/**
 * Average glyph advance as a fraction of font size for the sans-serif stack.
 * Used to wrap placeholder titles — SVG has no text measurement, so the width
 * has to be estimated. Erring narrow is correct: a short line looks fine, an
 * overflowing one bleeds outside the tile.
 */
const AVG_GLYPH_RATIO = 0.58
const MAX_PLACEHOLDER_LINES = 5

/**
 * Greedy word wrap to a character budget, hard-breaking words that are wider
 * than one line. Returns at most `maxLines`, ellipsising if the text ran over.
 */
export function wrapToLines(title: string, maxChars: number, maxLines: number): string[] {
  const words = title.trim().split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''

  const flush = () => {
    if (line) {
      lines.push(line)
      line = ''
    }
  }

  for (let i = 0; i < words.length; i++) {
    let word = words[i] as string

    while (word.length > maxChars && lines.length < maxLines) {
      flush()
      if (lines.length >= maxLines) break
      lines.push(`${word.slice(0, maxChars - 1)}-`)
      word = word.slice(maxChars - 1)
    }
    if (lines.length >= maxLines && !line) {
      // Out of room with words still pending — mark the truncation.
      const last = lines.length - 1
      lines[last] = `${(lines[last] as string).slice(0, Math.max(1, maxChars - 1))}…`
      return lines
    }

    const candidate = line ? `${line} ${word}` : word
    if (candidate.length > maxChars) {
      flush()
      if (lines.length >= maxLines) {
        const last = lines.length - 1
        lines[last] = `${(lines[last] as string).slice(0, Math.max(1, maxChars - 1))}…`
        return lines
      }
      line = word
    } else {
      line = candidate
    }
  }
  flush()
  return lines.slice(0, maxLines)
}

/** Placeholder for items with no artwork anywhere — the title on a dark card. */
function placeholderTile(w: number, h: number, r: number, title: string): Buffer {
  const fontSize = Math.round(w / 12)
  // Keep text clear of the rounded corners and the badge strip.
  const usableWidth = w * 0.86
  const maxChars = Math.max(6, Math.floor(usableWidth / (fontSize * AVG_GLYPH_RATIO)))
  const lines = wrapToLines(title, maxChars, MAX_PLACEHOLDER_LINES)

  const startY = h / 2 - ((lines.length - 1) * fontSize * 1.25) / 2
  const text = lines
    .map(
      (l, i) =>
        `<text x="${w / 2}" y="${startY + i * fontSize * 1.25}" font-family="${FONT_STACK}" font-size="${fontSize}" fill="#8b8b96" text-anchor="middle" dominant-baseline="middle">${escapeXml(l)}</text>`,
    )
    .join('')

  return Buffer.from(
    `<svg width="${w}" height="${h}">
      <rect width="${w}" height="${h}" rx="${r}" ry="${r}" fill="#17171f"/>
      <rect width="${w}" height="${h}" rx="${r}" ry="${r}" fill="none" stroke="#2a2a36" stroke-width="2"/>
      ${text}
    </svg>`,
  )
}

function overflowTile(w: number, h: number, r: number, count: number): Buffer {
  const big = Math.round(w / 4)
  const small = Math.round(w / 13)
  return Buffer.from(
    `<svg width="${w}" height="${h}">
      <rect width="${w}" height="${h}" rx="${r}" ry="${r}" fill="#1d1d27"/>
      <rect width="${w}" height="${h}" rx="${r}" ry="${r}" fill="none" stroke="#33333f" stroke-width="2"/>
      <text x="${w / 2}" y="${h / 2 - small}" font-family="${FONT_STACK}" font-size="${big}" font-weight="bold" fill="#e6e6ee" text-anchor="middle" dominant-baseline="middle">+${count}</text>
      <text x="${w / 2}" y="${h / 2 + big * 0.55}" font-family="${FONT_STACK}" font-size="${small}" fill="#9a9aa8" text-anchor="middle" dominant-baseline="middle">more</text>
    </svg>`,
  )
}

function badgeOverlay(w: number, h: number, label: string): Buffer {
  const fontSize = Math.max(10, Math.round(w / 18))
  const padX = Math.round(fontSize * 0.6)
  const boxH = Math.round(fontSize * 1.9)
  const boxW = Math.min(w - 12, Math.round(label.length * fontSize * 0.62) + padX * 2)
  const y = h - boxH - 8
  return Buffer.from(
    `<svg width="${w}" height="${h}">
      <rect x="8" y="${y}" width="${boxW}" height="${boxH}" rx="${Math.round(boxH / 2)}" fill="#000000" fill-opacity="0.72"/>
      <text x="${8 + boxW / 2}" y="${y + boxH / 2}" font-family="${FONT_STACK}" font-size="${fontSize}" font-weight="bold" fill="#ffffff" text-anchor="middle" dominant-baseline="middle">${escapeXml(label)}</text>
    </svg>`,
  )
}

async function renderCell(tile: CollageTile, w: number, h: number, radius: number): Promise<Buffer> {
  let base: Sharp
  if (tile.poster) {
    try {
      base = sharp(tile.poster).resize(w, h, { fit: 'cover', position: 'centre' })
    } catch {
      base = sharp(placeholderTile(w, h, radius, tile.title))
    }
  } else {
    base = sharp(placeholderTile(w, h, radius, tile.title))
  }

  const layers: OverlayOptions[] = []
  if (radius > 0) layers.push({ input: roundedMask(w, h, radius), blend: 'dest-in' })
  if (tile.badge) layers.push({ input: badgeOverlay(w, h, tile.badge), blend: 'over' })

  // ensureAlpha keeps the rounded-corner mask meaningful for opaque JPEG sources.
  return base
    .ensureAlpha()
    .composite(layers)
    .png()
    .toBuffer()
}

/**
 * Renders one collage for a newsletter section. Items beyond columns*rows are
 * dropped and reported as `overflowCount`, optionally as a "+N more" tile.
 */
export async function renderCollage(allTiles: CollageTile[], layout: CollageLayout): Promise<CollageResult> {
  const warnings: string[] = []
  const capacity = layout.columns * layout.rows
  if (allTiles.length === 0) throw new Error('renderCollage called with no tiles')

  const wantsOverflowTile = layout.showOverflowTile && allTiles.length > capacity
  const visibleCount = wantsOverflowTile ? capacity - 1 : Math.min(allTiles.length, capacity)
  const tiles = allTiles.slice(0, visibleCount)
  const overflowCount = allTiles.length - visibleCount

  const cellW = layout.posterWidth
  const cellH = Math.round(layout.posterWidth * 1.5)
  const cols = layout.columns
  const usedRows = Math.max(1, Math.ceil((tiles.length + (wantsOverflowTile ? 1 : 0)) / cols))

  const width = layout.padding * 2 + cols * cellW + (cols - 1) * layout.gutter
  const height = layout.padding * 2 + usedRows * cellH + (usedRows - 1) * layout.gutter

  const composites: OverlayOptions[] = []
  const cells = await Promise.all(tiles.map((t) => renderCell(t, cellW, cellH, layout.cornerRadius)))

  cells.forEach((buf, i) => {
    const col = i % cols
    const row = Math.floor(i / cols)
    composites.push({
      input: buf,
      left: layout.padding + col * (cellW + layout.gutter),
      top: layout.padding + row * (cellH + layout.gutter),
    })
  })

  if (wantsOverflowTile) {
    const i = tiles.length
    const svg = overflowTile(cellW, cellH, layout.cornerRadius, overflowCount)
    composites.push({
      input: await sharp(svg).png().toBuffer(),
      left: layout.padding + (i % cols) * (cellW + layout.gutter),
      top: layout.padding + Math.floor(i / cols) * (cellH + layout.gutter),
    })
  }

  const canvas = sharp({
    create: {
      width,
      height,
      channels: 4,
      background: layout.background,
    },
  }).composite(composites)

  const encoded =
    layout.format === 'jpeg'
      ? canvas.flatten({ background: layout.background }).jpeg({ quality: layout.quality, mozjpeg: true })
      : layout.format === 'png'
        ? canvas.png({ compressionLevel: 9 })
        : canvas.webp({ quality: layout.quality })

  let buffer = await encoded.toBuffer()

  // Discord rejects oversized uploads outright, so step the quality down rather
  // than failing the publish. PNG has no quality knob, so re-encode as WebP.
  if (buffer.byteLength > DISCORD_LIMITS.ATTACHMENT_BYTES) {
    warnings.push(
      `Collage was ${(buffer.byteLength / 1e6).toFixed(1)} MB, over Discord's ${DISCORD_LIMITS.ATTACHMENT_BYTES / 1e6} MB limit — re-encoded at lower quality.`,
    )
    for (const q of [70, 55, 40]) {
      buffer = await sharp({ create: { width, height, channels: 4, background: layout.background } })
        .composite(composites)
        .webp({ quality: q })
        .toBuffer()
      if (buffer.byteLength <= DISCORD_LIMITS.ATTACHMENT_BYTES) break
    }
  }

  const ext = layout.format === 'jpeg' ? 'jpg' : buffer.subarray(8, 12).toString() === 'WEBP' ? 'webp' : layout.format
  const hash = computeHash(tiles, layout, overflowCount)

  return {
    buffer,
    filename: `collage-${hash}.${ext}`,
    contentType: ext === 'jpg' ? 'image/jpeg' : ext === 'png' ? 'image/png' : 'image/webp',
    width,
    height,
    hash,
    overflowCount,
    warnings,
  }
}

/** Persists a rendered collage so the preview URL and the publish step share one file. */
export async function saveCollage(result: CollageResult): Promise<string> {
  const target = path.join(env.dirs.collages, result.filename)
  await fs.writeFile(target, result.buffer)
  return target
}

export async function readSavedCollage(filename: string): Promise<Buffer | null> {
  // Defend against path traversal — filename comes from the DB but is user-adjacent.
  const safe = path.basename(filename)
  try {
    return await fs.readFile(path.join(env.dirs.collages, safe))
  } catch {
    return null
  }
}
