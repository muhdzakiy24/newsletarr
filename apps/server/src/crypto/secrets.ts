import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { env } from '../env.js'

/**
 * Every upstream credential and webhook URL is encrypted at rest with a key
 * derived from APP_SECRET. The database file alone is not enough to impersonate
 * your Jellyfin server or post to your Discord channel.
 *
 * Format: v1.<iv-b64url>.<tag-b64url>.<ciphertext-b64url>
 */
const VERSION = 'v1'
// The salt is part of the key derivation: changing this string makes every
// already-stored secret undecryptable. Rename it only alongside a VERSION bump
// and a re-entry path for existing credentials.
const KEY = scryptSync(env.APP_SECRET, 'newsletarr:secretbox:v1', 32)

export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', KEY, iv)
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return [VERSION, iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join('.')
}

export class SecretDecryptError extends Error {
  constructor(cause?: unknown) {
    super(
      'Failed to decrypt a stored secret. This normally means APP_SECRET changed — ' +
        're-enter the affected credentials in the Connections page.',
    )
    this.name = 'SecretDecryptError'
    this.cause = cause
  }
}

export function decryptSecret(blob: string): string {
  const parts = blob.split('.')
  if (parts.length !== 4 || parts[0] !== VERSION) throw new SecretDecryptError('unrecognised envelope')
  const [, ivB64, tagB64, ctB64] = parts as [string, string, string, string]
  try {
    const decipher = createDecipheriv('aes-256-gcm', KEY, Buffer.from(ivB64, 'base64url'))
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'))
    return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64url')), decipher.final()]).toString('utf8')
  } catch (err) {
    throw new SecretDecryptError(err)
  }
}

/** Best-effort redaction for log lines and error messages. */
export function redact(s: string): string {
  return s
    .replace(/([?&](?:api_?key|token|apikey)=)[^&\s]+/gi, '$1***')
    .replace(/(https:\/\/discord\.com\/api\/webhooks\/\d+\/)[\w-]+/gi, '$1***')
}
