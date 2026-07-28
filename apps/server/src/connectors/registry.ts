import { eq } from 'drizzle-orm'
import type { ConnectionKind } from '@newsletarr/shared'
import { db, schema } from '../db/index.js'
import { decryptSecret } from '../crypto/secrets.js'
import { parseJson } from '../util.js'
import { JellyfinConnector } from './jellyfin.js'
import { JellystatConnector } from './jellystat.js'
import { JellyseerrConnector } from './jellyseerr.js'
import { RadarrConnector, SonarrConnector } from './arr.js'
import { TmdbConnector } from './tmdb.js'
import type { ConnectorCredentials } from './types.js'

export class ConnectionNotConfiguredError extends Error {
  constructor(readonly kind: ConnectionKind) {
    super(`The ${kind} connection is not configured or is disabled.`)
    this.name = 'ConnectionNotConfiguredError'
  }
}

type ConnectorFor = {
  jellyfin: JellyfinConnector
  jellystat: JellystatConnector
  jellyseerr: JellyseerrConnector
  radarr: RadarrConnector
  sonarr: SonarrConnector
  tmdb: TmdbConnector
}

const FACTORIES: { [K in ConnectionKind]: (c: ConnectorCredentials) => ConnectorFor[K] } = {
  jellyfin: (c) => new JellyfinConnector(c),
  jellystat: (c) => new JellystatConnector(c),
  jellyseerr: (c) => new JellyseerrConnector(c),
  radarr: (c) => new RadarrConnector(c),
  sonarr: (c) => new SonarrConnector(c),
  tmdb: (c) => new TmdbConnector(c),
}

/**
 * Builds connectors on demand from the encrypted rows. Instances are cheap and
 * stateless, so they are rebuilt per call rather than cached — that way editing
 * a credential in the UI takes effect immediately with no invalidation logic.
 */
export const connectors = {
  /** Throws if the connection is missing or disabled. Use for required paths. */
  require<K extends ConnectionKind>(kind: K): ConnectorFor[K] {
    const c = connectors.get(kind)
    if (!c) throw new ConnectionNotConfiguredError(kind)
    return c
  },

  /** Returns null when unconfigured or disabled, so optional features can skip. */
  get<K extends ConnectionKind>(kind: K): ConnectorFor[K] | null {
    const row = db.select().from(schema.connections).where(eq(schema.connections.kind, kind)).get()
    if (!row || !row.enabled) return null

    let secret: string | null = null
    if (row.secretEnc) {
      try {
        secret = decryptSecret(row.secretEnc)
      } catch {
        // Surfaced on the Connections page via the failing probe rather than crashing a job.
        return null
      }
    }

    const extra = parseJson<Record<string, unknown>>(row.extraJson, {})
    return FACTORIES[kind]({ baseUrl: row.baseUrl, secret, extra })
  },

  /** Builds a connector from unsaved input, so "Test" works before "Save". */
  fromCredentials<K extends ConnectionKind>(kind: K, creds: ConnectorCredentials): ConnectorFor[K] {
    return FACTORIES[kind](creds)
  },
}
