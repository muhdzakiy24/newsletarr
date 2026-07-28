import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import Fastify, { type FastifyError, type FastifyInstance, type FastifyServerOptions } from 'fastify'
import cors from '@fastify/cors'
import cookie from '@fastify/cookie'
import fastifyStatic from '@fastify/static'
import type { SessionUser } from '@newsletarr/shared'
import { env } from './env.js'
import { redact } from './crypto/secrets.js'
import { SESSION_COOKIE, resolveSession } from './auth/sessions.js'
import { authRoutes } from './routes/auth.js'
import { healthRoutes } from './routes/health.js'
import { connectionRoutes } from './routes/connections.js'
import { discordRoutes } from './routes/discord.js'
import { libraryRoutes } from './routes/library.js'
import { renderRoutes } from './routes/render.js'
import { newsletterRoutes } from './routes/newsletter.js'
import { retentionRoutes } from './routes/retention.js'

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the auth hook on every request; undefined when not signed in. */
    user?: SessionUser | undefined
  }
}

const WEB_DIST = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../../web/dist')

/**
 * Routes reachable without a session. Everything else under `/api` is closed.
 * Kept as an explicit allow-list rather than a deny-list so a new route is
 * private by mistake, never public by mistake.
 *
 * `/api/health` stays open because the container HEALTHCHECK calls it with no
 * credentials — the handler itself reduces the payload for anonymous callers.
 */
const PUBLIC_ROUTES = new Set([
  'GET /api/auth/state',
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'POST /api/setup/admin',
  'GET /api/health',
])

// Annotated explicitly so Fastify resolves to the plain HTTP overload rather
// than inferring an HTTP/2 server from the conditional transport spread.
const serverOptions: FastifyServerOptions = {
  logger: {
    level: env.LOG_LEVEL,
    ...(env.isProd ? {} : { transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss' } } }),
    // Credentials must never reach the log, even inside an error message.
    serializers: {
      err: (err: Error) => ({ type: err.name, message: redact(err.message), stack: err.stack ?? '' }),
    },
  },
  // Collage uploads are built server-side, but preview POSTs can carry big JSON.
  bodyLimit: 4 * 1024 * 1024,
  trustProxy: true,
}

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify(serverOptions)

  if (!env.isProd) {
    await app.register(cors, { origin: env.WEB_ORIGIN, credentials: true })
  }
  await app.register(cookie, { secret: env.APP_SECRET })

  /**
   * Resolves the session for every request, then gates `/api`. Non-API paths fall
   * through untouched so the SPA shell and its assets can load the login screen.
   */
  app.addHook('onRequest', async (req, reply) => {
    req.user = resolveSession(req.cookies[SESSION_COOKIE]) ?? undefined

    const url = req.url.split('?')[0] ?? ''
    if (!url.startsWith('/api/')) return
    if (PUBLIC_ROUTES.has(`${req.method} ${url}`)) return
    if (req.user) return

    return reply.code(401).send({ error: 'Not authenticated' })
  })

  await app.register(authRoutes)
  await app.register(healthRoutes)
  await app.register(connectionRoutes)
  await app.register(discordRoutes)
  await app.register(libraryRoutes)
  await app.register(renderRoutes)
  await app.register(newsletterRoutes)
  await app.register(retentionRoutes)

  app.setErrorHandler((err: FastifyError, req, reply) => {
    const status = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500
    if (status >= 500) req.log.error({ err }, 'request failed')
    else req.log.warn({ err: { message: redact(err.message) } }, 'request rejected')
    reply.code(status).send({ error: redact(err.message) })
  })

  // In production the built SPA is served from the same origin, so there is one
  // container, one port, and no CORS to configure behind a reverse proxy.
  if (fs.existsSync(WEB_DIST)) {
    await app.register(fastifyStatic, { root: WEB_DIST, prefix: '/' })
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) {
        return reply.code(404).send({ error: `No route for ${req.method} ${req.url}` })
      }
      return reply.sendFile('index.html')
    })
  } else {
    app.setNotFoundHandler((req, reply) =>
      reply.code(404).send({
        error: `No route for ${req.method} ${req.url}`,
        ...(req.url.startsWith('/api/')
          ? {}
          : { hint: 'Web UI not built. Run `npm run dev` for the Vite dev server, or `npm run build`.' }),
      }),
    )
  }

  return app
}
