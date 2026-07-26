import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sqlite } from './index.js'

const MIGRATIONS_DIR = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../../migrations')

/**
 * Deliberately tiny forward-only migration runner: apply every unapplied
 * `NNNN_name.sql` in filename order, each inside a transaction. Keeps the
 * container's first boot dependency-free — no migration CLI required.
 */
export function runMigrations(log: (msg: string) => void = console.log): { applied: string[] } {
  sqlite.exec(`CREATE TABLE IF NOT EXISTS _migrations (
    name TEXT PRIMARY KEY,
    applied_at INTEGER NOT NULL
  )`)

  if (!fs.existsSync(MIGRATIONS_DIR)) {
    throw new Error(`Migrations directory not found: ${MIGRATIONS_DIR}`)
  }

  const done = new Set(
    sqlite.prepare('SELECT name FROM _migrations').all().map((r) => (r as { name: string }).name),
  )
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()

  const applied: string[] = []
  const record = sqlite.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)')

  for (const file of files) {
    if (done.has(file)) continue
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8')
    sqlite.exec('BEGIN')
    try {
      sqlite.exec(sql)
      record.run(file, Date.now())
      sqlite.exec('COMMIT')
    } catch (err) {
      sqlite.exec('ROLLBACK')
      throw new Error(`Migration ${file} failed: ${(err as Error).message}`, { cause: err })
    }
    applied.push(file)
    log(`migration applied: ${file}`)
  }
  return { applied }
}

// `npm run db:migrate`
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const { applied } = runMigrations()
  console.log(applied.length ? `Applied ${applied.length} migration(s).` : 'Database already up to date.')
  process.exit(0)
}
