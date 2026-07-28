import type { Cadence, ResolvedPeriod } from '@newsletarr/shared'

/**
 * Period boundaries, in local time.
 *
 * Local is correct and deliberate: "new this month" means the operator's month,
 * not UTC's, and an issue published at 09:00 Jakarta on the 1st must not include
 * yesterday evening's additions. `TZ` from `.env` is already applied to the
 * process by `env.ts`'s `loadEnvFile`, so plain `Date` component math is
 * TZ-correct without any date library.
 */

export interface Period extends ResolvedPeriod {
  /** Month of `start`, for `{{monthName}}` / `{{monthShort}}` / `{{year}}`. */
  monthName: string
  monthShort: string
  year: number
}

const MONTH_LONG = new Intl.DateTimeFormat(undefined, { month: 'long' })
const MONTH_SHORT = new Intl.DateTimeFormat(undefined, { month: 'short' })
const DAY_MONTH = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' })
const DAY_MONTH_YEAR = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())

/** Whole days between two local midnights. Rounded because DST makes some days 23h. */
const daysBetween = (a: Date, b: Date) => Math.round((a.getTime() - b.getTime()) / 86_400_000)

/** ISO-8601 week number and its week-numbering year (which can differ from the calendar year). */
function isoWeek(d: Date): { year: number; week: number } {
  // The Thursday of this week decides which year the week belongs to.
  // `(getDay() + 6) % 7` is Monday-based 0..6, so Thursday is +3 from it.
  const thursday = startOfDay(d)
  thursday.setDate(thursday.getDate() + 3 - ((thursday.getDay() + 6) % 7))
  const jan1 = new Date(thursday.getFullYear(), 0, 1)
  return { year: thursday.getFullYear(), week: Math.floor(daysBetween(thursday, jan1) / 7) + 1 }
}

/** Formats an instant as a day, e.g. "2 Aug" — used for `{{leavingDate}}` and week labels. */
export function formatDay(ms: number, withYear = false): string {
  return (withYear ? DAY_MONTH_YEAR : DAY_MONTH).format(new Date(ms))
}

/**
 * Pins a cadence and an anchor instant to real boundaries. `end` is exclusive,
 * so `[start, end)` tiles the calendar with no gap and no double-counting.
 */
export function resolvePeriod(cadence: Cadence, anchor: number = Date.now()): Period {
  const at = new Date(anchor)
  let start: Date
  let end: Date
  let key: string
  let label: string

  if (cadence === 'monthly') {
    start = new Date(at.getFullYear(), at.getMonth(), 1)
    end = new Date(at.getFullYear(), at.getMonth() + 1, 1)
    key = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`
    label = `${MONTH_LONG.format(start)} ${start.getFullYear()}`
  } else {
    start = startOfDay(at)
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7)) // back to Monday
    end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7)
    const { year, week } = isoWeek(start)
    key = `${year}-W${String(week).padStart(2, '0')}`
    label = `${DAY_MONTH.format(start)} – ${DAY_MONTH_YEAR.format(new Date(end.getTime() - 1))}`
  }

  return {
    cadence,
    key,
    start: start.getTime(),
    end: end.getTime(),
    label,
    monthName: MONTH_LONG.format(start),
    monthShort: MONTH_SHORT.format(start),
    year: start.getFullYear(),
  }
}

/** The period after this one — the window the "Upcoming" section looks into. */
export function nextPeriod(period: Period): Period {
  return resolvePeriod(period.cadence, period.end)
}

/** A Discord target's stored schedule. `day` is an ISO day-of-week when weekly. */
export interface Schedule {
  cadence: Cadence
  day: number
  hour: number
}

/**
 * Has this schedule's moment inside the period containing `now` already passed?
 *
 * `>=` on the day rather than `===` is the entire catch-up design: a server that
 * was down at 09:00 on the 1st answers true at 09:00 on the 2nd, so the issue
 * still goes out — late, logged, but out. It stops answering true once the period
 * rolls over, so a fortnight of downtime cannot publish a stale issue for a month
 * that has already ended. Croner does not backfill a missed fire and, because of
 * this, does not need to.
 *
 * The same `true` is what the daily edit-in-place refresh rides on, which is why
 * the check is by hour and not by "has it published yet".
 *
 * DST: on a spring-forward day the scheduled hour may not exist and the fire is
 * missed, so the next day picks it up. On fall-back it fires twice and the second
 * is an in-place edit of a post that just went out. Neither is worth a branch.
 */
export function scheduleReached(schedule: Schedule, now: Date = new Date()): boolean {
  if (now.getHours() !== schedule.hour) return false
  if (schedule.cadence !== 'weekly') return now.getDate() >= schedule.day
  // Monday-based 1..7. A day-of-month value left over from a cadence switch is
  // clamped rather than left to never match — publishing on Sunday is a better
  // answer to a stale config than never publishing at all.
  return ((now.getDay() + 6) % 7) + 1 >= Math.min(schedule.day, 7)
}
