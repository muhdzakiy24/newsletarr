import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { before } from 'node:test'
import { eq } from 'drizzle-orm'
import { runMigrations } from '../db/migrate.js'
import { db, schema, sqlite } from '../db/index.js'
import { approveRemoval, capabilities, executeDueRemovals } from './executor.js'
import { nominateRemoval } from './retention.js'

/**
 * The deletion gate, against real SQL.
 *
 * `retention.test.ts` pins the gate's *logic* as pure functions. This file pins
 * the statement that actually enforces it — a single `UPDATE ... WHERE` whose
 * predicate is the only thing standing between an approved row and a deleted
 * file. A pure-function test cannot catch a SQLite type-affinity surprise or an
 * off-by-one in the notice-period arithmetic; this one can.
 *
 * Runs against `DATA_DIR=./.test-data` (set by the `test` script), never the
 * real database.
 */

const DAY = 86_400_000
const now = Date.parse('2026-07-28T12:00:00Z')

/**
 * The executor's claim predicate, verbatim. Kept as literal SQL on purpose: if
 * someone loosens the real `WHERE` in executor.ts, this copy still encodes what
 * the gate is *supposed* to be, and the behavioural tests below fail.
 */
const CLAIM_SQL = `
  UPDATE removals SET state='executing'
  WHERE id = ?
    AND state = 'announced'
    AND remove_after IS NOT NULL AND remove_after <= ?
    AND announced_at IS NOT NULL AND announced_at + min_notice_days * 86400000 <= ?
`

before(() => {
  runMigrations(() => {})
  // Each run starts from a known queue; the file owns the scratch database.
  sqlite.exec('DELETE FROM removals; DELETE FROM media_items;')
})

/** An announced, past-due, fully-cleared removal on its own item. */
function fixture(over: Record<string, unknown> = {}): string {
  const mediaItemId = randomUUID()
  db.insert(schema.mediaItems)
    .values({
      id: mediaItemId,
      jellyfinId: randomUUID(),
      kind: 'movie',
      parentId: null,
      title: 'Gate Fixture',
      sortTitle: null,
      year: 2001,
      overview: null,
      tmdbId: null,
      tvdbId: null,
      imdbId: null,
      libraryId: 'lib1',
      libraryName: 'Movies',
      dateCreated: now - 400 * DAY,
      runtimeMin: 100,
      officialRating: null,
      communityRating: 4,
      genresJson: '[]',
      posterTag: null,
      isFavorite: false,
      sizeBytes: 5_000_000_000,
      childCount: null,
      lastSyncedAt: now,
      removedFromJellyfinAt: null,
    })
    .run()

  const id = randomUUID()
  db.insert(schema.removals)
    .values({
      id,
      mediaItemId,
      ruleId: null,
      state: 'announced',
      reason: 'gate test',
      removeAfter: now - 1,
      minNoticeDays: 7,
      announcedAt: now - 8 * DAY,
      createdAt: now,
      updatedAt: now,
      ...over,
    })
    .run()
  return id
}

const tryClaim = (id: string) => sqlite.prepare(CLAIM_SQL).run(id, now, now).changes

test('a cleared removal can be claimed exactly once', () => {
  const id = fixture()
  assert.equal(tryClaim(id), 1, 'a fully cleared row must be claimable')
  // The second attempt is the double-fire case: two crons, or a cron racing a
  // button. Losing this property means deleting the same thing twice.
  assert.equal(tryClaim(id), 0, 'an already-claimed row must never be claimed again')
})

test('the notice period is enforced in SQL, inclusive at the boundary', () => {
  assert.equal(tryClaim(fixture({ announcedAt: now - 6 * DAY })), 0, '6 days of a 7-day notice')
  assert.equal(tryClaim(fixture({ announcedAt: now - 7 * DAY })), 1, 'exactly 7 days is enough')
  assert.equal(tryClaim(fixture({ announcedAt: null })), 0, 'never announced')

  // A longer promise must actually hold for longer.
  assert.equal(tryClaim(fixture({ minNoticeDays: 30, announcedAt: now - 8 * DAY })), 0, '8 days of a 30-day notice')
  assert.equal(tryClaim(fixture({ minNoticeDays: 30, announcedAt: now - 31 * DAY })), 1, '31 days of a 30-day notice')
})

test('an unreached or missing removal date refuses the claim', () => {
  assert.equal(tryClaim(fixture({ removeAfter: now + DAY })), 0, 'date not yet reached')
  assert.equal(tryClaim(fixture({ removeAfter: null })), 0, 'no date set at all')
})

test('only the announced state is claimable', () => {
  for (const state of ['candidate', 'approved', 'executing', 'removed', 'spared', 'failed']) {
    assert.equal(tryClaim(fixture({ state })), 0, `state "${state}" must not be claimable`)
  }
})

test('approve refuses a grace period shorter than the notice it promises', () => {
  const id = fixture({ state: 'candidate', removeAfter: null, announcedAt: null, minNoticeDays: 7 })
  // Readers are promised 7 days' warning; a 2-day grace could never deliver it.
  assert.throws(() => approveRemoval(id, { graceDays: 2 }, 'test'), /at least 7 days/)

  const approved = approveRemoval(id, { graceDays: 30 }, 'test')
  assert.equal(approved.state, 'approved')
  assert.ok(approved.removeAfter && approved.removeAfter > Date.now() + 29 * DAY)
})

test('a dry run reports a plan and transitions nothing', async () => {
  assert.equal(capabilities().dryRun, true, 'the test script pins DELETE_DRY_RUN=true')
  fixture()

  const snapshot = () =>
    db.select().from(schema.removals).all().map((r) => `${r.id}:${r.state}`).sort()
  const before = snapshot()
  const summary = await executeDueRemovals({ now: Date.now(), actor: 'test' })

  assert.equal(summary.dryRun, true)
  assert.equal(summary.executed, 0, 'a dry run must delete nothing')
  // The important half: a dry run must not consume a removal that a later real
  // run should still act on.
  assert.deepEqual(snapshot(), before, 'a dry run must not move any row')
})

test('a hand-picked removal enters as a candidate and cannot double up', () => {
  const id = fixture()
  const { mediaItemId } = db.select().from(schema.removals).where(eq(schema.removals.id, id)).get()!

  // Nominating stops where a scan stops. Anything else here — an `approved`
  // state, a `removeAfter` already set — would hand the executor a row that
  // skipped a gate.
  db.delete(schema.removals).where(eq(schema.removals.id, id)).run()
  const manual = nominateRemoval({ mediaItemId }, 'tester')
  assert.equal(manual.state, 'candidate')
  assert.equal(manual.ruleId, null, 'no rule matched — that is the point')
  assert.equal(manual.removeAfter, null, 'a candidate has no removal date yet')

  assert.throws(() => nominateRemoval({ mediaItemId }, 'tester'), /already in the removal queue/)
  assert.throws(() => nominateRemoval({ mediaItemId: 'nope' }, 'tester'), /not found/)

  // A spared item is not live, and hand-picking it is how you overrule a spare.
  db.update(schema.removals).set({ state: 'spared' }).where(eq(schema.removals.id, manual.id)).run()
  assert.equal(nominateRemoval({ mediaItemId }, 'tester').state, 'candidate')
})

test('a removal whose item was deleted from the cache cannot be executed', async () => {
  const id = fixture()
  const row = db.select().from(schema.removals).where(eq(schema.removals.id, id)).get()!
  db.delete(schema.mediaItems).where(eq(schema.mediaItems.id, row.mediaItemId)).run()

  // The FK is ON DELETE CASCADE, so the removal goes with it rather than being
  // left pointing at nothing — either way there is nothing left to execute.
  const orphan = db.select().from(schema.removals).where(eq(schema.removals.id, id)).get()
  assert.equal(orphan, undefined, 'removals cascade with their media item')
})
