import { eq } from 'drizzle-orm'
import type { FastifyPluginAsync } from 'fastify'
import {
  CONNECTION_META,
  ConnectionInput,
  ConnectionKind,
  REQUIRED_CONNECTIONS,
  type ConnectionPublic,
} from '@newsletarr/shared'
import { db, schema } from '../db/index.js'
import { decryptSecret, encryptSecret } from '../crypto/secrets.js'
import { connectors } from '../connectors/registry.js'
import { audit } from '../services/jobs.js'

function toPublic(row: typeof schema.connections.$inferSelect): ConnectionPublic {
  let extra: Record<string, unknown> = {}
  try {
    extra = JSON.parse(row.extraJson) as Record<string, unknown>
  } catch {
    extra = {}
  }
  return {
    kind: row.kind as ConnectionPublic['kind'],
    label: row.label,
    baseUrl: row.baseUrl,
    hasSecret: Boolean(row.secretEnc),
    enabled: row.enabled,
    extra,
    lastCheckAt: row.lastCheckAt,
    lastCheckOk: row.lastCheckOk,
    lastCheckError: row.lastCheckError,
    lastCheckDetail: row.lastCheckDetail,
  }
}

export const connectionRoutes: FastifyPluginAsync = async (app) => {
  app.get('/api/connections', async () => {
    const rows = db.select().from(schema.connections).all()
    const byKind = new Map(rows.map((r) => [r.kind, r]))
    return ConnectionKind.options.map((kind) => {
      const row = byKind.get(kind)
      return {
        ...(row
          ? toPublic(row)
          : ({
              kind,
              label: null,
              baseUrl: '',
              hasSecret: false,
              enabled: false,
              extra: {},
              lastCheckAt: null,
              lastCheckOk: null,
              lastCheckError: null,
              lastCheckDetail: null,
            } satisfies ConnectionPublic)),
        meta: CONNECTION_META[kind],
        required: REQUIRED_CONNECTIONS.includes(kind),
        configured: Boolean(row),
      }
    })
  })

  app.put<{ Params: { kind: string } }>('/api/connections/:kind', async (req, reply) => {
    const kind = ConnectionKind.safeParse(req.params.kind)
    if (!kind.success) return reply.code(404).send({ error: 'Unknown connection kind' })

    const parsed = ConnectionInput.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid input', issues: parsed.error.issues })
    }
    const input = parsed.data
    const meta = CONNECTION_META[kind.data]
    if (meta.needsBaseUrl && !input.baseUrl.trim()) {
      return reply.code(400).send({ error: `${meta.label} needs a base URL.` })
    }

    const now = Date.now()
    const existing = db.select().from(schema.connections).where(eq(schema.connections.kind, kind.data)).get()

    // An omitted secret means "leave the stored one alone" so the UI never has
    // to round-trip a credential it is not allowed to read back.
    const secretEnc = input.secret ? encryptSecret(input.secret) : (existing?.secretEnc ?? null)

    const values = {
      label: input.label ?? null,
      baseUrl: input.baseUrl.trim().replace(/\/+$/, ''),
      secretEnc,
      enabled: input.enabled,
      extraJson: JSON.stringify(input.extra),
      updatedAt: now,
    }

    if (existing) {
      db.update(schema.connections).set(values).where(eq(schema.connections.kind, kind.data)).run()
    } else {
      db.insert(schema.connections)
        .values({ kind: kind.data, ...values, createdAt: now })
        .run()
    }

    audit({
      action: 'connection.save',
      targetKind: 'connection',
      targetId: kind.data,
      actor: 'web',
      detail: { baseUrl: values.baseUrl, secretChanged: Boolean(input.secret), enabled: input.enabled },
    })

    const row = db.select().from(schema.connections).where(eq(schema.connections.kind, kind.data)).get()
    return toPublic(row!)
  })

  /**
   * Tests either the saved credential or an unsaved one supplied in the body,
   * so "Test" works before "Save" — the usual way people set these up.
   */
  app.post<{ Params: { kind: string } }>('/api/connections/:kind/test', async (req, reply) => {
    const kind = ConnectionKind.safeParse(req.params.kind)
    if (!kind.success) return reply.code(404).send({ error: 'Unknown connection kind' })

    const body = (req.body ?? {}) as Partial<{ baseUrl: string; secret: string; extra: Record<string, unknown> }>
    let connector
    if (body.baseUrl !== undefined || body.secret !== undefined) {
      const existing = db.select().from(schema.connections).where(eq(schema.connections.kind, kind.data)).get()
      let extra: Record<string, unknown> = {}
      try {
        extra = body.extra ?? (existing ? (JSON.parse(existing.extraJson) as Record<string, unknown>) : {})
      } catch {
        extra = {}
      }
      // Reuse the stored secret when the form left the field untouched.
      let secret = body.secret ?? null
      if (secret === null && existing?.secretEnc) {
        try {
          secret = decryptSecret(existing.secretEnc)
        } catch {
          secret = null
        }
      }
      connector = connectors.fromCredentials(kind.data, {
        baseUrl: (body.baseUrl ?? existing?.baseUrl ?? '').replace(/\/+$/, ''),
        secret,
        extra,
      })
    } else {
      connector = connectors.get(kind.data)
      if (!connector) {
        return reply.code(400).send({ error: `${CONNECTION_META[kind.data].label} is not configured or is disabled.` })
      }
    }

    const result = await connector.probe()

    db.update(schema.connections)
      .set({
        lastCheckAt: Date.now(),
        lastCheckOk: result.ok,
        lastCheckError: result.error,
        lastCheckDetail: result.detail,
      })
      .where(eq(schema.connections.kind, kind.data))
      .run()

    return result
  })

  app.delete<{ Params: { kind: string } }>('/api/connections/:kind', async (req, reply) => {
    const kind = ConnectionKind.safeParse(req.params.kind)
    if (!kind.success) return reply.code(404).send({ error: 'Unknown connection kind' })
    db.delete(schema.connections).where(eq(schema.connections.kind, kind.data)).run()
    audit({ action: 'connection.delete', targetKind: 'connection', targetId: kind.data, actor: 'web' })
    return reply.code(204).send()
  })
}
