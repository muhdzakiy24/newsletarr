import { inArray } from 'drizzle-orm'
import { z } from 'zod'
import type { FastifyPluginAsync } from 'fastify'
import { CollageLayout } from '@newsletarr/shared'
import { db, schema } from '../db/index.js'
import { getPoster } from '../render/posterCache.js'
import { readSavedCollage, renderCollage, saveCollage, type CollageTile } from '../render/collage.js'

const RenderRequest = z.object({
  itemIds: z.array(z.string()).min(1).max(60),
  layout: CollageLayout.partial().optional(),
  /** Optional per-item corner labels, keyed by media item id. */
  badges: z.record(z.string(), z.string()).optional(),
  /** Return the image inline instead of JSON metadata. */
  inline: z.boolean().default(false),
})

export const renderRoutes: FastifyPluginAsync = async (app) => {
  /**
   * Renders a collage from arbitrary library items. This is what the template
   * editor's preview pane calls — the same code path publishing uses, so what
   * you approve is what ships.
   */
  app.post('/api/render/collage', async (req, reply) => {
    const parsed = RenderRequest.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid input', issues: parsed.error.issues })
    const { itemIds, badges, inline } = parsed.data
    const layout = CollageLayout.parse(parsed.data.layout ?? {})

    const rows = db.select().from(schema.mediaItems).where(inArray(schema.mediaItems.id, itemIds)).all()
    if (rows.length === 0) return reply.code(404).send({ error: 'None of those item ids exist in the local cache.' })

    // Preserve the caller's ordering — the newsletter's sort is meaningful.
    const byId = new Map(rows.map((r) => [r.id, r]))
    const ordered = itemIds.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => Boolean(r))

    const tiles: CollageTile[] = await Promise.all(
      ordered.map(async (row) => ({
        id: row.id,
        title: row.title,
        badge: badges?.[row.id] ?? null,
        poster: await getPoster({
          jellyfinId: row.jellyfinId,
          posterTag: row.posterTag,
          tmdbId: row.tmdbId,
          kind: row.kind as 'movie' | 'series' | 'season',
        }),
      })),
    )

    const result = await renderCollage(tiles, layout)
    await saveCollage(result)

    if (inline) {
      return reply.type(result.contentType).header('Cache-Control', 'private, max-age=3600').send(result.buffer)
    }

    return {
      filename: result.filename,
      url: `/api/collages/${result.filename}`,
      contentType: result.contentType,
      width: result.width,
      height: result.height,
      sizeBytes: result.buffer.byteLength,
      hash: result.hash,
      overflowCount: result.overflowCount,
      missingPosters: tiles.filter((t) => !t.poster).map((t) => t.title),
      warnings: result.warnings,
    }
  })

  app.get<{ Params: { filename: string } }>('/api/collages/:filename', async (req, reply) => {
    const buffer = await readSavedCollage(req.params.filename)
    if (!buffer) return reply.code(404).send({ error: 'Collage not found — re-render it.' })
    const ext = req.params.filename.split('.').pop()
    const type = ext === 'jpg' ? 'image/jpeg' : ext === 'png' ? 'image/png' : 'image/webp'
    // Content-addressed filenames can be cached hard.
    return reply.type(type).header('Cache-Control', 'private, max-age=31536000, immutable').send(buffer)
  })
}
