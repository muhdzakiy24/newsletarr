import { z } from 'zod'
import path from 'node:path'
import fs from 'node:fs'

const RawEnv = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  APP_SECRET: z.string().min(16, 'APP_SECRET must be at least 16 characters — see .env.example'),
  DATA_DIR: z.string().default('./data'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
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
    console.error(`Invalid environment:\n${issues}\n`)
    process.exit(1)
  }
  const e = parsed.data
  const dataDir = path.resolve(e.DATA_DIR)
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
  }
}

export const env = load()
export type Env = typeof env
