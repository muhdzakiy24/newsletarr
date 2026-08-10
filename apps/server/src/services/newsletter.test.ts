import assert from 'node:assert/strict'
import test from 'node:test'
import { renderTemplate, unknownTokens } from '../render/template.js'
import { wrapToLines } from '../render/collage.js'
import { resolvePeriod, nextPeriod, scheduleReached } from './period.js'
import { seasonRangeLabel } from './seasons.js'

/**
 * Runs under a pinned TZ (see the `test` script) because period boundaries are
 * local-time by design. Anything here that breaks silently produces a newsletter
 * covering the wrong days, which nobody notices until it has been posted.
 */

const at = (iso: string) => Date.parse(iso)

test('monthly period covers the calendar month, end-exclusive', () => {
  const july = resolvePeriod('monthly', at('2026-07-15T13:00:00Z'))
  assert.equal(july.key, '2026-07')
  assert.equal(july.start, at('2026-07-01T00:00:00Z'))
  assert.equal(july.end, at('2026-08-01T00:00:00Z'))
  assert.equal(july.label, 'July 2026')

  // The boundaries themselves must land in exactly one period.
  assert.equal(resolvePeriod('monthly', july.start).key, '2026-07')
  assert.equal(resolvePeriod('monthly', july.end).key, '2026-08')
  assert.equal(resolvePeriod('monthly', july.end - 1).key, '2026-07')
})

test('weekly period runs Monday to Monday with ISO week numbering', () => {
  const week = resolvePeriod('weekly', at('2026-07-15T13:00:00Z')) // a Wednesday
  assert.equal(week.start, at('2026-07-13T00:00:00Z'))
  assert.equal(week.end, at('2026-07-20T00:00:00Z'))
  assert.equal(week.key, '2026-W29')

  // A week belongs to the ISO year holding its Thursday, not to whichever year
  // its days fall in — 2026 is a 53-week year and this is the last of them.
  assert.equal(resolvePeriod('weekly', at('2027-01-01T12:00:00Z')).key, '2026-W53')
  assert.equal(resolvePeriod('weekly', at('2027-01-04T12:00:00Z')).key, '2027-W01')
})

test('periods tile with no gap', () => {
  for (const cadence of ['weekly', 'monthly'] as const) {
    const p = resolvePeriod(cadence, at('2026-12-20T00:00:00Z'))
    assert.equal(nextPeriod(p).start, p.end, `${cadence} leaves a gap`)
    assert.notEqual(nextPeriod(p).key, p.key)
  }
})

/**
 * The schedule predicate. Getting this wrong either never publishes or publishes
 * a stale issue for a period that has ended, and both are silent.
 */
test('scheduleReached fires at the hour, then stays true for the rest of the period', () => {
  const monthly = { cadence: 'monthly' as const, day: 1, hour: 9 }
  const on = (iso: string) => scheduleReached(monthly, new Date(iso))

  assert.equal(on('2026-07-01T08:59:00Z'), false, 'too early')
  assert.equal(on('2026-07-01T09:30:00Z'), true, 'the send')
  assert.equal(on('2026-07-01T10:00:00Z'), false, 'only at its own hour')
  assert.equal(on('2026-07-05T09:00:00Z'), true, 'catch-up after downtime, and the daily refresh')
  assert.equal(on('2026-07-31T09:00:00Z'), true, 'still the same period')

  // A mid-month schedule must not fire before its day, even at the right hour.
  const mid = { cadence: 'monthly' as const, day: 15, hour: 9 }
  assert.equal(scheduleReached(mid, new Date('2026-07-14T09:00:00Z')), false)
  assert.equal(scheduleReached(mid, new Date('2026-07-15T09:00:00Z')), true)

  // Weekly counts the ISO week, so Sunday is still "at or after Monday".
  const weekly = { cadence: 'weekly' as const, day: 1, hour: 9 }
  assert.equal(scheduleReached(weekly, new Date('2026-07-13T09:00:00Z')), true, 'Monday')
  assert.equal(scheduleReached(weekly, new Date('2026-07-19T09:00:00Z')), true, 'Sunday')
  const saturday = { cadence: 'weekly' as const, day: 6, hour: 9 }
  assert.equal(scheduleReached(saturday, new Date('2026-07-17T09:00:00Z')), false, 'Friday')
  assert.equal(scheduleReached(saturday, new Date('2026-07-18T09:00:00Z')), true, 'Saturday')
  // A day-of-month left over from a cadence switch clamps instead of never matching.
  assert.equal(scheduleReached({ cadence: 'weekly', day: 28, hour: 9 }, new Date('2026-07-19T09:00:00Z')), true)
})

test('renderTemplate substitutes, blanks unknowns, and drops empty blocks', () => {
  const ctx = { title: 'Dune', year: 2024, seasonLabel: '', rating: 0 }
  assert.equal(renderTemplate('**{{title}}**{{#year}} ({{year}}){{/year}}', ctx), '**Dune** (2024)')
  assert.equal(renderTemplate('{{title}}{{#seasonLabel}} {{seasonLabel}}{{/seasonLabel}}', ctx), 'Dune')
  // 0 is absent on purpose: "★ 0.0" for an unrated title is worse than nothing.
  assert.equal(renderTemplate('{{#rating}}★{{rating}}{{/rating}}', ctx), '')
  assert.equal(renderTemplate('{{nope}}!', ctx), '!')
  // No code execution, no expressions — the input is operator-edited text.
  assert.equal(renderTemplate('{{ title }}', ctx), '{{ title }}')
})

test('unknownTokens catches typos in both plain and block form', () => {
  assert.deepEqual(unknownTokens('{{titel}} {{#yaer}}x{{/yaer}}', ['title', 'year']), ['titel', 'yaer'])
  assert.deepEqual(unknownTokens('{{title}}{{#year}}y{{/year}}', ['title', 'year']), [])
})

/**
 * Placeholder titles are wrapped against an *estimated* glyph width, because SVG
 * offers no text measurement. The invariant that keeps text inside the tile is
 * "never exceed maxChars, never exceed maxLines" — if either slips, the title
 * bleeds outside the poster in a collage that has already been published.
 */
test('wrapToLines never overflows its width or line budget', () => {
  assert.deepEqual(wrapToLines('Dune Part Two', 20, 3), ['Dune Part Two'])
  assert.deepEqual(wrapToLines('Dune Part Two', 9, 3), ['Dune Part', 'Two'])

  // A single word wider than the line is hard-broken with a hyphen, not left to
  // run off the edge.
  assert.deepEqual(wrapToLines('Supercalifragilistic', 10, 3), ['Supercali-', 'fragilist-', 'ic'])

  // Out of lines with words still pending: the last line is ellipsised.
  const clipped = wrapToLines('one two three four five six seven eight', 9, 2)
  assert.equal(clipped.length, 2)
  assert.ok(clipped[1]?.endsWith('…'), `expected an ellipsis, got ${JSON.stringify(clipped)}`)

  // The invariant, over inputs chosen to hit every branch.
  for (const title of ['', '   ', 'a', 'Shogun', 'Supercalifragilisticexpialidocious', 'a bb ccc dddd eeeee ffffff']) {
    for (const maxChars of [6, 10, 25]) {
      for (const maxLines of [1, 2, 5]) {
        const lines = wrapToLines(title, maxChars, maxLines)
        assert.ok(lines.length <= maxLines, `${JSON.stringify(title)} produced ${lines.length} lines`)
        for (const line of lines) {
          assert.ok(line.length <= maxChars, `line ${JSON.stringify(line)} exceeds ${maxChars}`)
        }
      }
    }
  }
})

test('seasonRangeLabel collapses runs but keeps gaps visible', () => {
  const s = (n: number) => ({ title: `Season ${n}` })
  assert.equal(seasonRangeLabel([s(1)]), 'S01')
  assert.equal(seasonRangeLabel([s(3), s(1), s(2)]), 'S01–S03')
  assert.equal(seasonRangeLabel([s(1), s(4)]), 'S01, S04')
  assert.equal(seasonRangeLabel([{ title: 'Specials' }]), 'Specials')
})
