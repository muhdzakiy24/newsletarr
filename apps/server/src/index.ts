import { env } from './env.js'
import { runMigrations } from './db/migrate.js'
import { seedDefaults } from './services/defaults.js'
import { buildApp } from './app.js'
import { startScheduler } from './scheduler/index.js'
import { sqlite } from './db/index.js'

async function main(): Promise<void> {
  // Migrate before anything reads the schema, so a fresh volume just works.
  runMigrations((msg) => console.log(msg))

  const app = await buildApp()
  seedDefaults((msg) => app.log.info(msg))

  const jobs = startScheduler(app.log)

  await app.listen({ host: env.HOST, port: env.PORT })
  app.log.info(
    { dataDir: env.dirs.data, tz: env.TZ, deleteDryRun: env.DELETE_DRY_RUN, envFile: env.envFile },
    `newsletarr listening on http://${env.HOST}:${env.PORT}`,
  )
  if (env.DELETE_DRY_RUN) {
    app.log.warn('DELETE_DRY_RUN is on — removals will be announced and logged but never executed.')
  }

  let shuttingDown = false
  const shutdown = async (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    app.log.info(`${signal} received, shutting down`)
    for (const job of jobs) job.stop()
    await app.close()
    sqlite.close()
    process.exit(0)
  }
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
  process.on('SIGINT', () => void shutdown('SIGINT'))
}

main().catch((err) => {
  console.error('Fatal startup error:', err)
  process.exit(1)
})
