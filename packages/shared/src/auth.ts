import { z } from 'zod'

/**
 * Auth is single-admin by design: one account, created by the setup wizard, with
 * no roles and no invite flow. See migration 0002 for the database-level
 * enforcement of "exactly one user".
 */

export const USERNAME_RULES = 'Letters, numbers, dot, dash and underscore; 3–64 characters.'
export const PASSWORD_MIN = 10

export const Username = z
  .string()
  .trim()
  .min(3, 'Username must be at least 3 characters.')
  .max(64, 'Username must be at most 64 characters.')
  .regex(/^[A-Za-z0-9._-]+$/, USERNAME_RULES)

export const Password = z
  .string()
  .min(PASSWORD_MIN, `Password must be at least ${PASSWORD_MIN} characters.`)
  // Bounded because scrypt hashes the whole input; an unbounded field is a cheap
  // way to make the server do expensive work.
  .max(200, 'Password must be at most 200 characters.')

export const LoginInput = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(200),
})
export type LoginInput = z.infer<typeof LoginInput>

export const CreateAdminInput = z.object({
  username: Username,
  password: Password,
})
export type CreateAdminInput = z.infer<typeof CreateAdminInput>

export const ChangePasswordInput = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: Password,
})
export type ChangePasswordInput = z.infer<typeof ChangePasswordInput>

export const SessionUser = z.object({
  id: z.string(),
  username: z.string(),
  createdAt: z.number(),
  lastLoginAt: z.number().nullable(),
})
export type SessionUser = z.infer<typeof SessionUser>

/**
 * The one endpoint the SPA calls before rendering anything. It answers both
 * "does an admin exist yet" (→ wizard) and "am I logged in" (→ login page),
 * so there is no flash of the wrong screen.
 */
export const AuthState = z.object({
  /** An admin account exists. False only on a brand-new install. */
  configured: z.boolean(),
  authenticated: z.boolean(),
  /** True once the wizard has been finished or explicitly skipped. */
  setupComplete: z.boolean(),
  user: SessionUser.nullable(),
})
export type AuthState = z.infer<typeof AuthState>

/** Wizard steps, in order. `optional` steps can be skipped without configuring anything. */
export const SETUP_STEPS = [
  { id: 'admin', label: 'Admin account', optional: false },
  { id: 'jellyfin', label: 'Jellyfin', optional: false },
  { id: 'services', label: 'Optional services', optional: true },
  { id: 'discord', label: 'Discord', optional: true },
  { id: 'done', label: 'Done', optional: false },
] as const

export type SetupStepId = (typeof SETUP_STEPS)[number]['id']
