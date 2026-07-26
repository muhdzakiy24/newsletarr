import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import {
  AuthState,
  ChangePasswordInput,
  CreateAdminInput,
  LoginInput,
  type SessionUser,
} from '@newsletarr/shared'
import { verifyPassword } from '../auth/passwords.js'
import {
  SESSION_COOKIE,
  createSession,
  destroyOtherSessions,
  destroySession,
} from '../auth/sessions.js'
import {
  adminExists,
  createAdmin,
  getAdmin,
  isSetupComplete,
  markSetupComplete,
  recordLogin,
  setPassword,
  throttleCheck,
  throttleFail,
  throttleReset,
} from '../auth/store.js'
import { audit } from '../services/jobs.js'

/**
 * Cookie is httpOnly + SameSite=Lax and never readable by JS. `secure` is
 * decided per-request from the (proxy-aware) protocol rather than hardcoded:
 * self-hosted installs are routinely reached over plain HTTP on a LAN, and a
 * hardcoded `secure: true` would silently discard the cookie there, producing a
 * login page that "does nothing".
 */
function cookieOptions(req: FastifyRequest, maxAgeSec: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    path: '/',
    secure: req.protocol === 'https',
    maxAge: maxAgeSec,
  }
}

function issueSession(req: FastifyRequest, reply: FastifyReply, userId: string): void {
  const { token, expiresAt } = createSession(userId, {
    userAgent: req.headers['user-agent'],
    ip: req.ip,
  })
  reply.setCookie(SESSION_COOKIE, token, cookieOptions(req, Math.floor((expiresAt - Date.now()) / 1000)))
}

function toState(user: SessionUser | null): AuthState {
  return {
    configured: adminExists(),
    authenticated: Boolean(user),
    setupComplete: isSetupComplete(),
    user,
  }
}

export const authRoutes: FastifyPluginAsync = async (app) => {
  /** The SPA's first call. Public, and deliberately says nothing beyond what the login screen needs. */
  app.get('/api/auth/state', async (req) => toState(req.user ?? null))

  app.get('/api/auth/me', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Not authenticated' })
    return req.user
  })

  /**
   * Creates the one admin account. Public *only* while no admin exists — once
   * one does, this is the most dangerous endpoint in the app, so it hard-fails
   * with 409 rather than falling through to any update path.
   */
  app.post('/api/setup/admin', async (req, reply) => {
    if (adminExists()) {
      return reply.code(409).send({ error: 'An admin account already exists. Sign in instead.' })
    }
    const parsed = CreateAdminInput.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid input', issues: parsed.error.issues })
    }

    let user
    try {
      user = await createAdmin(parsed.data.username, parsed.data.password)
    } catch (err) {
      // The singleton UNIQUE constraint tripped — two setup requests raced.
      if (/UNIQUE|constraint/i.test(err instanceof Error ? err.message : String(err))) {
        return reply.code(409).send({ error: 'An admin account already exists. Sign in instead.' })
      }
      throw err
    }

    issueSession(req, reply, user.id)
    recordLogin(user.id)
    audit({ action: 'auth.admin.create', targetKind: 'user', targetId: user.id, actor: parsed.data.username })
    req.log.info({ username: user.username }, 'admin account created via setup wizard')

    return reply.code(201).send(
      toState({ id: user.id, username: user.username, createdAt: user.createdAt, lastLoginAt: Date.now() }),
    )
  })

  app.post('/api/auth/login', async (req, reply) => {
    const throttleKey = req.ip
    const gate = throttleCheck(throttleKey)
    if (gate.blocked) {
      reply.header('retry-after', String(gate.retryAfterSec))
      return reply
        .code(429)
        .send({ error: `Too many failed attempts. Try again in ${gate.retryAfterSec}s.` })
    }

    const parsed = LoginInput.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: 'Username and password are required.' })

    const admin = getAdmin()
    // Same generic message and a real hash comparison either way, so the response
    // does not reveal whether the username exists.
    const ok = admin
      ? parsed.data.username === admin.username && (await verifyPassword(parsed.data.password, admin.passwordHash))
      : await verifyPassword(parsed.data.password, 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')

    if (!ok || !admin) {
      throttleFail(throttleKey)
      audit({ action: 'auth.login.fail', targetKind: 'user', actor: parsed.data.username, detail: { ip: req.ip } })
      req.log.warn({ ip: req.ip, username: parsed.data.username }, 'failed login')
      return reply.code(401).send({ error: 'Incorrect username or password.' })
    }

    throttleReset(throttleKey)
    issueSession(req, reply, admin.id)
    recordLogin(admin.id)
    audit({ action: 'auth.login', targetKind: 'user', targetId: admin.id, actor: admin.username })

    return toState({
      id: admin.id,
      username: admin.username,
      createdAt: admin.createdAt,
      lastLoginAt: Date.now(),
    })
  })

  app.post('/api/auth/logout', async (req, reply) => {
    destroySession(req.cookies[SESSION_COOKIE])
    reply.clearCookie(SESSION_COOKIE, { path: '/' })
    if (req.user) audit({ action: 'auth.logout', targetKind: 'user', targetId: req.user.id, actor: req.user.username })
    return toState(null)
  })

  app.post('/api/auth/password', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Not authenticated' })
    const parsed = ChangePasswordInput.safeParse(req.body)
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Invalid input' })
    }

    const admin = getAdmin()
    if (!admin || !(await verifyPassword(parsed.data.currentPassword, admin.passwordHash))) {
      return reply.code(401).send({ error: 'Current password is incorrect.' })
    }

    await setPassword(admin.id, parsed.data.newPassword)
    const revoked = destroyOtherSessions(admin.id, req.cookies[SESSION_COOKIE])
    audit({
      action: 'auth.password.change',
      targetKind: 'user',
      targetId: admin.id,
      actor: admin.username,
      detail: { sessionsRevoked: revoked },
    })
    return { ok: true, sessionsRevoked: revoked }
  })

  /** Dismisses the wizard. Requires auth, so it cannot be used to skip step 1. */
  app.post('/api/setup/complete', async (req, reply) => {
    if (!req.user) return reply.code(401).send({ error: 'Not authenticated' })
    markSetupComplete()
    audit({ action: 'setup.complete', actor: req.user.username })
    return toState(req.user)
  })
}
