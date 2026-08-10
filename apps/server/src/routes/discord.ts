import { randomUUID } from 'node:crypto'
import { desc, eq } from 'drizzle-orm'
import type { FastifyPluginAsync } from 'fastify'
import { DiscordTargetInput, type DiscordTargetPublic } from '@newsletarr/shared'
import { db, schema } from '../db/index.js'
import { decryptSecret, encryptSecret } from '../crypto/secrets.js'
import { publisher } from '../publish/webhookPublisher.js'
import { parseWebhookUrl } from '../publish/webhookPublisher.js'
import { audit } from '../services/jobs.js'
import { parseOr400 } from '../util.js'

function toPublic(row: typeof schema.discordTargets.$inferSelect): DiscordTargetPublic {
  return {
    id: row.id,
    label: row.label,
    hasWebhook: Boolean(row.webhookUrlEnc),
    channelId: row.channelId,
    guildId: row.guildId,
    webhookName: row.webhookName,
    threadId: row.threadId,
    username: row.username,
    avatarUrl: row.avatarUrl,
    enabled: row.enabled,
    scheduleEnabled: row.scheduleEnabled,
    // Stored as free text; anything but 'weekly' means monthly, which is also the
    // column default, so an unreadable value degrades to the safer cadence.
    scheduleCadence: row.scheduleCadence === 'weekly' ? 'weekly' : 'monthly',
    scheduleDay: row.scheduleDay,
    scheduleHour: row.scheduleHour,
    scheduleRefresh: row.scheduleRefresh,
    lastCheckAt: row.lastCheckAt,
    lastCheckOk: row.lastCheckOk,
    lastCheckError: row.lastCheckError,
    createdAt: row.createdAt,
  }
}

function resolveWebhookUrl(row: typeof schema.discordTargets.$inferSelect): string {
  if (!row.webhookUrlEnc) throw new Error(`Target "${row.label}" has no webhook URL stored.`)
  return decryptSecret(row.webhookUrlEnc)
}

export const discordRoutes: FastifyPluginAsync = async (app) => {
  app.get('/api/discord/targets', async () => {
    return db.select().from(schema.discordTargets).orderBy(desc(schema.discordTargets.createdAt)).all().map(toPublic)
  })

  app.post('/api/discord/targets', async (req, reply) => {
    const input = parseOr400(DiscordTargetInput, req.body)
    if (!input.webhookUrl) return reply.code(400).send({ error: 'A webhook URL is required.' })

    try {
      parseWebhookUrl(input.webhookUrl)
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message })
    }

    const now = Date.now()
    const id = randomUUID()

    // Resolve the channel up front so the UI can show where posts will land
    // without ever handing the secret URL back to the browser.
    let identity: Awaited<ReturnType<typeof publisher.identify>> | null = null
    try {
      identity = await publisher.identify({ webhookUrl: input.webhookUrl, threadId: input.threadId ?? null })
    } catch (err) {
      return reply.code(400).send({ error: `Discord rejected that webhook: ${(err as Error).message}` })
    }

    db.insert(schema.discordTargets)
      .values({
        id,
        label: input.label,
        webhookUrlEnc: encryptSecret(input.webhookUrl),
        channelId: identity.channelId,
        guildId: identity.guildId,
        webhookName: identity.name,
        threadId: input.threadId ?? null,
        username: input.username ?? null,
        avatarUrl: input.avatarUrl ?? null,
        enabled: input.enabled,
        scheduleEnabled: input.scheduleEnabled,
        scheduleCadence: input.scheduleCadence,
        scheduleDay: input.scheduleDay,
        scheduleHour: input.scheduleHour,
        scheduleRefresh: input.scheduleRefresh,
        lastCheckAt: now,
        lastCheckOk: true,
        lastCheckError: null,
        createdAt: now,
        updatedAt: now,
      })
      .run()

    audit({
      action: 'discord.target.create',
      targetKind: 'discord_target',
      targetId: id,
      actor: 'web',
      detail: { label: input.label, channelId: identity.channelId },
    })

    const row = db.select().from(schema.discordTargets).where(eq(schema.discordTargets.id, id)).get()
    return reply.code(201).send(toPublic(row!))
  })

  app.patch<{ Params: { id: string } }>('/api/discord/targets/:id', async (req, reply) => {
    const row = db.select().from(schema.discordTargets).where(eq(schema.discordTargets.id, req.params.id)).get()
    if (!row) return reply.code(404).send({ error: 'Target not found' })

    const input = parseOr400(DiscordTargetInput.partial(), req.body)

    const values: Partial<typeof schema.discordTargets.$inferInsert> = { updatedAt: Date.now() }
    if (input.label !== undefined) values.label = input.label
    if (input.threadId !== undefined) values.threadId = input.threadId ?? null
    if (input.username !== undefined) values.username = input.username ?? null
    if (input.avatarUrl !== undefined) values.avatarUrl = input.avatarUrl ?? null
    if (input.enabled !== undefined) values.enabled = input.enabled
    if (input.scheduleEnabled !== undefined) values.scheduleEnabled = input.scheduleEnabled
    if (input.scheduleCadence !== undefined) values.scheduleCadence = input.scheduleCadence
    if (input.scheduleDay !== undefined) values.scheduleDay = input.scheduleDay
    if (input.scheduleHour !== undefined) values.scheduleHour = input.scheduleHour
    if (input.scheduleRefresh !== undefined) values.scheduleRefresh = input.scheduleRefresh
    if (input.webhookUrl) {
      try {
        parseWebhookUrl(input.webhookUrl)
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message })
      }
      values.webhookUrlEnc = encryptSecret(input.webhookUrl)
    }

    db.update(schema.discordTargets).set(values).where(eq(schema.discordTargets.id, row.id)).run()
    audit({ action: 'discord.target.update', targetKind: 'discord_target', targetId: row.id, actor: 'web' })

    const updated = db.select().from(schema.discordTargets).where(eq(schema.discordTargets.id, row.id)).get()
    return toPublic(updated!)
  })

  app.post<{ Params: { id: string } }>('/api/discord/targets/:id/test', async (req, reply) => {
    const row = db.select().from(schema.discordTargets).where(eq(schema.discordTargets.id, req.params.id)).get()
    if (!row) return reply.code(404).send({ error: 'Target not found' })

    let result
    try {
      result = await publisher.verify({ webhookUrl: resolveWebhookUrl(row), threadId: row.threadId })
    } catch (err) {
      result = { ok: false, detail: null, error: (err as Error).message, latencyMs: 0 }
    }

    db.update(schema.discordTargets)
      .set({ lastCheckAt: Date.now(), lastCheckOk: result.ok, lastCheckError: result.error })
      .where(eq(schema.discordTargets.id, row.id))
      .run()

    return result
  })

  /** Posts a throwaway message so you can confirm formatting in the real channel. */
  app.post<{ Params: { id: string } }>('/api/discord/targets/:id/hello', async (req, reply) => {
    const row = db.select().from(schema.discordTargets).where(eq(schema.discordTargets.id, req.params.id)).get()
    if (!row) return reply.code(404).send({ error: 'Target not found' })

    const target = { webhookUrl: resolveWebhookUrl(row), threadId: row.threadId }
    const sent = await publisher.send(target, {
      embeds: [
        {
          title: '📺 Jellyfin newsletter connected',
          description:
            'This channel is now wired up. Monthly **New**, **Leaving** and **Upcoming** posts will appear here.',
          color: 0x5865f2,
          footer: { text: 'Test message — safe to delete' },
        },
      ],
      username: row.username,
      avatarUrl: row.avatarUrl,
    })

    audit({
      action: 'discord.test_message',
      targetKind: 'discord_target',
      targetId: row.id,
      actor: 'web',
      detail: { messageId: sent.messageId },
    })
    return sent
  })

  app.delete<{ Params: { id: string } }>('/api/discord/targets/:id', async (req, reply) => {
    const row = db.select().from(schema.discordTargets).where(eq(schema.discordTargets.id, req.params.id)).get()
    if (!row) return reply.code(404).send({ error: 'Target not found' })
    db.delete(schema.discordTargets).where(eq(schema.discordTargets.id, row.id)).run()
    audit({ action: 'discord.target.delete', targetKind: 'discord_target', targetId: row.id, actor: 'web' })
    return reply.code(204).send()
  })
}
