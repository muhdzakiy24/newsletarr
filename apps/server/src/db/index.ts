import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { env } from '../env.js'
import * as schema from './schema.js'

/** Named explicitly so the emitted .d.ts can reference the type (TS4023). */
export type SqliteDatabase = Database.Database

export const sqlite: SqliteDatabase = new Database(env.dbPath)

// WAL keeps the web UI responsive while a library sync is writing.
sqlite.pragma('journal_mode = WAL')
sqlite.pragma('foreign_keys = ON')
sqlite.pragma('busy_timeout = 5000')
sqlite.pragma('synchronous = NORMAL')

export const db = drizzle(sqlite, { schema })
export { schema }
export type Db = typeof db
