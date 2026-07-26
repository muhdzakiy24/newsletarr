import { z } from 'zod'
import path from 'node:path'
import fs from 'node:fs'

/**
 * Load `.env` before validating, using Node's own loader rather than dotenv:
 * one less dependency, and real environment variables still take precedence,
 * which is what keeps docker-compose's `environment:` block authoritative over
 * any `.env` that ends up inside the image.
 *
 * The search walks *upward* from the cwd because `npm run dev` executes the
 * server workspace with `apps/server` as its working directory, while `.env`
 * lives at the repo root. Set `ENV_FILE` to point somewhere else explicitly.
 */
function findEnvFile(): string | null {
  const explicit = process.env['ENV_FILE']
  if (explicit) return fs.existsSync(explicit) ? path.resolve(explicit) : null

  let dir = process.cwd()
  for (let i = 0; i < 5; i++) {
    const candidate = path.join(dir, '.env')
    if (fs.existsSync(candidate)) return candidate
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

const envFile = findEnvFile()
if (envFile) {
  try {
    process.loadEnvFile(envFile)
  } catch {
    // Unreadable or malformed. Fall through to validation below, which reports
    // precisely which variables are missing.
  }
}

const RawEnv = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  APP_SECRET: z.string().min(16, 'APP_SECRET must be at least 16 characters — see .env.example'),
  DATA_DIR: z.string().default('./data'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3901),
  TZ: z.string().default('UTC'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
  DELETE_DRY_RUN: z
    .string()
    .default('true')
    .transform((v) => v !== 'false'),
})

function load() {
  const parsed = RawEnv.safeParse(process.env)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n')
    // Say where the config was read from. "APP_SECRET is undefined" while a
    // perfectly good .env sits unread two directories up is the most confusing
    // way this can fail.
    const source = envFile
      ? `Loaded .env from ${envFile}`
      : `No .env file found (searched upward from ${process.cwd()}).\n` +
        `  Create one:  cp .env.example .env && echo "APP_SECRET=$(openssl rand -base64 48)" >> .env`
    console.error(`Invalid environment:\n${issues}\n\n${source}\n`)
    process.exit(1)
  }
  const e = parsed.data
  // Anchor a relative DATA_DIR to the directory holding `.env`, not the cwd.
  // npm runs a workspace script with that workspace as cwd, so a cwd-relative
  // `./data` would put the database in apps/server/data under `npm run dev` and
  // in ./data when launched from the repo root — two databases, same install.
  // An absolute DATA_DIR (Docker sets /data) is unaffected either way.
  const anchor = envFile ? path.dirname(envFile) : process.cwd()
  const dataDir = path.resolve(anchor, e.DATA_DIR)
  const dirs = {
    data: dataDir,
    posters: path.join(dataDir, 'posters'),
    collages: path.join(dataDir, 'collages'),
  }
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true })

  return {
    ...e,
    isProd: e.NODE_ENV === 'production',
    dirs,
    dbPath: path.join(dataDir, 'newsletarr.db'),
    /** Null when configuration came entirely from the real environment (Docker). */
    envFile,
  }
}

export const env = load()
export type Env = typeof env
