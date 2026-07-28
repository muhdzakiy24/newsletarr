/**
 * Season numbering, recovered from text.
 *
 * `media_items` has no season number column — Jellyfin supplies one, but only
 * the name survives the sync — so the number is read back out of "Season 12" or
 * a numeric SortName. Shared between the library list (ordering) and the
 * newsletter (the `{{seasonLabel}}` token) so the two cannot disagree about
 * which season a row is.
 */

export interface SeasonNamed {
  title: string
  sortTitle?: string | null
}

/** Null for anything without a number in it — "Specials", "Miniseries". */
export function seasonNumber(row: SeasonNamed): number | null {
  const match = /\d+/.exec(row.title) ?? /\d+/.exec(row.sortTitle ?? '')
  return match ? Number(match[0]) : null
}

/** "S02", or the season's own name when it has no number. */
export function seasonLabel(row: SeasonNamed): string {
  const n = seasonNumber(row)
  return n === null ? row.title : `S${String(n).padStart(2, '0')}`
}

/** "S01–S03" for a run, "S01, S04" when there is a gap, "S02" for one. */
export function seasonRangeLabel(rows: SeasonNamed[]): string {
  const numbered = rows
    .map((r) => ({ row: r, n: seasonNumber(r) }))
    .sort((a, b) => (a.n ?? Number.MAX_SAFE_INTEGER) - (b.n ?? Number.MAX_SAFE_INTEGER))
  if (numbered.length === 1) return seasonLabel(numbered[0]!.row)

  const parts: string[] = []
  let run: typeof numbered = []
  const flush = () => {
    if (run.length === 0) return
    const first = run[0]!
    const last = run[run.length - 1]!
    parts.push(run.length > 1 ? `${seasonLabel(first.row)}–${seasonLabel(last.row)}` : seasonLabel(first.row))
    run = []
  }
  for (const entry of numbered) {
    const prev = run[run.length - 1]
    if (prev && entry.n !== null && prev.n !== null && entry.n === prev.n + 1) run.push(entry)
    else {
      flush()
      run = [entry]
    }
  }
  flush()
  return parts.join(', ')
}
