import assert from 'node:assert/strict'
import test from 'node:test'
import { RetentionFilter, protectLibraryFilter } from '@newsletarr/shared'
import { matchesFilter, type ItemForRules } from './retention.js'
import { planRemoval, routeFor, type DeleteCapabilities } from './executor.js'

/**
 * The deletion gate.
 *
 * Everything below is a guard against losing media. These are pure functions on
 * purpose — the gate has to be assertable without a database, a Jellyfin, or a
 * willingness to actually delete something to find out whether it works.
 */

const DAY = 86_400_000
const NOW = Date.parse('2026-07-28T12:00:00Z')

const ALL: DeleteCapabilities = { radarr: true, sonarr: true, jellyfin: true, dryRun: false }

// Typed as the real row is — both timestamps are nullable, and the null cases
// are exactly the ones the gate has to refuse.
const announced: {
  id: string
  mediaItemId: string
  state: string
  removeAfter: number | null
  minNoticeDays: number
  announcedAt: number | null
} = {
  id: 'r1',
  mediaItemId: 'm1',
  state: 'announced',
  removeAfter: NOW - 1,
  minNoticeDays: 7,
  announcedAt: NOW - 8 * DAY,
}
const movie = { title: 'Dune', kind: 'movie', sizeBytes: 8_000_000_000 }

test('a fully cleared removal is executable', () => {
  const plan = planRemoval(announced, movie, ALL, NOW)
  assert.deepEqual(plan.blocks, [])
  assert.equal(plan.executable, true)
  assert.equal(plan.via, 'radarr')
})

test('every gate independently blocks execution', () => {
  const blocked = (removal: Partial<typeof announced>, caps: DeleteCapabilities = ALL) =>
    planRemoval({ ...announced, ...removal }, movie, caps, NOW).blocks

  // Gate 2: only a human-approved *and* published row is executable.
  assert.ok(blocked({ state: 'candidate' }).includes('not_announced'))
  assert.ok(blocked({ state: 'approved' }).includes('not_announced'))
  assert.ok(blocked({ state: 'removed' }).includes('not_announced'))

  // Gate 3a: the promised date has to have arrived.
  assert.ok(blocked({ removeAfter: NOW + DAY }).includes('remove_after_in_future'))
  assert.ok(blocked({ removeAfter: null }).includes('remove_after_in_future'))

  // Gate 3b: the notice period runs from the announcing issue.
  assert.ok(blocked({ announcedAt: null }).includes('notice_period_not_met'))
  assert.ok(blocked({ announcedAt: NOW - 6 * DAY }).includes('notice_period_not_met'))
  assert.ok(!blocked({ announcedAt: NOW - 7 * DAY }).includes('notice_period_not_met'), 'boundary is inclusive')

  // Gate 1: the global switch, which must not be satisfiable by anything else.
  assert.deepEqual(blocked({}, { ...ALL, dryRun: true }), ['dry_run'])

  // Nothing can perform the delete.
  assert.ok(blocked({}, { radarr: false, sonarr: false, jellyfin: false, dryRun: false }).includes('no_arr_connection'))
})

test('a removal whose item vanished from the cache is never executable', () => {
  const plan = planRemoval(announced, null, ALL, NOW)
  assert.equal(plan.executable, false)
  assert.ok(plan.blocks.includes('item_missing'))
  assert.equal(plan.via, 'none')
})

/**
 * The worst thing this app could do. Sonarr has no delete-one-season endpoint —
 * `DELETE /api/v3/series/{id}` removes the whole show — so a season must never
 * route there, even when Sonarr is the obvious connector for the item's type.
 */
test('a season never routes to Sonarr', () => {
  assert.equal(routeFor('season', ALL), 'jellyfin')
  assert.equal(routeFor('season', { ...ALL, jellyfin: false }), 'none')
  assert.equal(routeFor('season', { radarr: false, sonarr: true, jellyfin: false, dryRun: false }), 'none')

  // The other kinds still prefer their *arr, which is what makes the above a
  // deliberate exception rather than an accident of ordering.
  assert.equal(routeFor('series', ALL), 'sonarr')
  assert.equal(routeFor('movie', ALL), 'radarr')
  assert.equal(routeFor('movie', { ...ALL, radarr: false }), 'jellyfin')
  assert.equal(routeFor('series', { ...ALL, sonarr: false }), 'jellyfin')
})

// ---------------------------------------------------------------- rule matching

const filter = (over: Partial<RetentionFilter> = {}) =>
  RetentionFilter.parse({ kinds: ['movie'], addedBeforeDays: 180, noPlaysInDays: 90, ...over })

const item = (over: Partial<ItemForRules> = {}): ItemForRules => ({
  id: 'm1',
  kind: 'movie',
  libraryId: 'lib1',
  dateCreated: NOW - 400 * DAY,
  communityRating: 5,
  sizeBytes: 4_000_000_000,
  isFavorite: false,
  genres: ['Action'],
  collections: [],
  playsTotal: 0,
  lastPlayedAt: null,
  ...over,
})

test('an old, never-played, unloved item matches', () => {
  assert.equal(matchesFilter(item(), filter(), NOW), true)
})

test('unknown fields never satisfy a filter', () => {
  // Each of these is a field the app does not know. Answering "yes" to any of
  // them would turn missing metadata into a deletion.
  assert.equal(matchesFilter(item({ dateCreated: null }), filter(), NOW), false)
  assert.equal(matchesFilter(item({ communityRating: null }), filter({ maxCommunityRating: 6 }), NOW), false)
  assert.equal(matchesFilter(item({ sizeBytes: null }), filter({ minSizeBytes: 1 }), NOW), false)
  // Never-synced collection membership: the shield is unreadable, so the item is
  // not a candidate. Reading it as "in no collection" deletes what the shield
  // was bought to protect.
  assert.equal(matchesFilter(item({ collections: null }), filter({ excludeCollections: ['Keep Forever'] }), NOW), false)
})

test('a collection shield keeps its members out of the queue', () => {
  const shielded = filter({ excludeCollections: ['keep forever'] })
  assert.equal(matchesFilter(item({ collections: ['Keep Forever'] }), shielded, NOW), false)
  assert.equal(matchesFilter(item({ collections: ['Christmas'] }), shielded, NOW), true)
  assert.equal(matchesFilter(item({ collections: [] }), shielded, NOW), true)
  // A rule with no collection shield never asks, so unknown membership is harmless.
  // `filter()` alone would not show this: the schema default is ['Keep Forever'].
  assert.equal(matchesFilter(item({ collections: null }), filter({ excludeCollections: [] }), NOW), true)
})

test('recent plays, favorites and excluded genres all protect an item', () => {
  assert.equal(matchesFilter(item({ lastPlayedAt: NOW - 10 * DAY }), filter(), NOW), false)
  assert.equal(matchesFilter(item({ lastPlayedAt: NOW - 89 * DAY }), filter(), NOW), false)
  assert.equal(matchesFilter(item({ lastPlayedAt: NOW - 91 * DAY }), filter(), NOW), true)

  assert.equal(matchesFilter(item({ isFavorite: true }), filter(), NOW), false)
  assert.equal(matchesFilter(item({ isFavorite: true }), filter({ excludeFavorites: false }), NOW), true)

  // Case-insensitive: nobody types genre names the way Jellyfin stores them.
  assert.equal(matchesFilter(item(), filter({ excludeGenres: ['action'] }), NOW), false)
  assert.equal(matchesFilter(item(), filter({ excludeGenres: ['Horror'] }), NOW), true)
})

test('kind, library and play-count ceilings are respected', () => {
  assert.equal(matchesFilter(item({ kind: 'series' }), filter(), NOW), false)
  assert.equal(matchesFilter(item({ kind: 'series' }), filter({ kinds: ['series'] }), NOW), true)

  assert.equal(matchesFilter(item(), filter({ libraryIds: ['other'] }), NOW), false)
  assert.equal(matchesFilter(item(), filter({ libraryIds: ['lib1'] }), NOW), true)
  assert.equal(matchesFilter(item({ libraryId: null }), filter({ libraryIds: ['lib1'] }), NOW), false)

  assert.equal(matchesFilter(item({ playsTotal: 5 }), filter({ maxPlaysTotal: 3 }), NOW), false)
  assert.equal(matchesFilter(item({ playsTotal: 2 }), filter({ maxPlaysTotal: 3 }), NOW), true)

  // A freshly added item is never a candidate, however unwatched it is.
  assert.equal(matchesFilter(item({ dateCreated: NOW - 10 * DAY }), filter(), NOW), false)
})

/**
 * The "never touch this library" preset. A protect rule is evaluated by the same
 * `matchesFilter` as a suggest rule, so every narrowing default has to be cleared
 * or the shield quietly covers only part of the library — and a non-empty
 * `excludeCollections` would shield nothing at all for any item whose membership
 * has not synced, while the suggest rules keep running.
 */
test('protectLibraryFilter shields everything in one library', () => {
  const shield = protectLibraryFilter('kids')
  assert.deepEqual(shield.excludeCollections, [], 'a collections filter would hole the shield before the first sync')

  const whatever: Array<Partial<ItemForRules>> = [
    {},
    { dateCreated: NOW - DAY },
    { isFavorite: true },
    { lastPlayedAt: NOW },
    { kind: 'series' },
    { kind: 'season' },
    { communityRating: null },
    { sizeBytes: null },
    { playsTotal: 99 },
    { genres: ['Action'] },
    { collections: null },
  ]
  for (const over of whatever) {
    assert.equal(matchesFilter(item({ libraryId: 'kids', ...over }), shield, NOW), true, JSON.stringify(over))
  }

  // ...and nothing outside that library.
  assert.equal(matchesFilter(item({ libraryId: 'other' }), shield, NOW), false)
})
