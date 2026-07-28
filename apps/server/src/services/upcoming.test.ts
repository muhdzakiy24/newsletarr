import assert from 'node:assert/strict'
import test from 'node:test'
import { radarrRows, requesterIndex, sonarrRows } from './upcoming.js'
import { SEERR_REQUEST_STATUS } from '../connectors/jellyseerr.js'

/** The calendar → row mapping, which is the whole of Upcoming that can be wrong. */
const NOW = Date.parse('2026-07-28T00:00:00Z')

const requesters = requesterIndex([
  { id: 1, status: SEERR_REQUEST_STATUS.APPROVED, type: 'movie', media: { tmdbId: 693134 }, requestedBy: { id: 7, displayName: 'Alice' } },
  { id: 2, status: SEERR_REQUEST_STATUS.DECLINED, type: 'tv', media: { tvdbId: 121361 }, requestedBy: { id: 8, username: 'bob' } },
])

test('a declined request credits nobody', () => {
  assert.equal(requesters.get('tmdb:693134'), 'Alice')
  assert.equal(requesters.get('tvdb:121361'), undefined)
})

test('a movie already in cinemas is announced on its digital date', () => {
  const [row] = radarrRows(
    [
      {
        id: 3,
        title: 'Dune: Part Two',
        year: 2026,
        tmdbId: 693134,
        inCinemas: '2026-03-01T00:00:00Z',
        digitalRelease: '2026-08-10T00:00:00Z',
        physicalRelease: '2026-09-01T00:00:00Z',
      },
    ],
    requesters,
    NOW,
  )
  assert.equal(row?.releaseKind, 'digital')
  assert.equal(row?.releaseAt, Date.parse('2026-08-10T00:00:00Z'))
  assert.equal(row?.requestedBy, 'Alice')
})

test('what is already downloaded is not upcoming', () => {
  assert.deepEqual(radarrRows([{ id: 4, title: 'Arrival', hasFile: true, digitalRelease: '2026-08-10' }], requesters, NOW), [])
  assert.deepEqual(sonarrRows([{ id: 5, seriesId: 1, seasonNumber: 2, episodeNumber: 1, hasFile: true, airDateUtc: '2026-08-02T01:00:00Z', series: { title: 'Severance' } }], requesters), [])
})

test('an episode carries its season and series identity', () => {
  const rows = sonarrRows(
    [
      {
        id: 6,
        seriesId: 1,
        seasonNumber: 3,
        episodeNumber: 1,
        airDateUtc: '2026-08-02T01:00:00Z',
        series: { title: 'Severance', year: 2022, tvdbId: 121361, tmdbId: 95396 },
      },
      // No series payload — nothing to print, so it must not become a row.
      { id: 7, seriesId: 2, seasonNumber: 1, episodeNumber: 1, airDateUtc: '2026-08-03T01:00:00Z' },
    ],
    requesters,
  )
  assert.equal(rows.length, 1)
  const [row] = rows
  assert.equal(row?.title, 'Severance')
  assert.equal(row?.seasonNumber, 3)
  assert.equal(row?.kind, 'series')
  assert.equal(row?.requestedBy, null)
})
