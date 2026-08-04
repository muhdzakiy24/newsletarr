import { useState } from 'react'
import type { LibraryEntry, MediaItemWithStats } from '@newsletarr/shared'
import { api, useAsync } from '../api.js'
import { Banner, Button, Card, Input, Spinner } from '../components/ui.js'

function fmtBytes(n: number | null): string {
  if (!n) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(v < 10 && i > 1 ? 1 : 0)} ${units[i]}`
}

function fmtDate(ms: number | null): string {
  return ms ? new Date(ms).toLocaleDateString() : '—'
}

/** Shared by every row: title, favourite star and the library chip. */
function TitleCell({ item }: { item: MediaItemWithStats }) {
  return (
    <>
      <span className="font-medium">{item.title}</span>
      {item.year ? <span className="text-[var(--color-ink-dim)]"> ({item.year})</span> : null}
      {item.isFavorite ? <span title="Favorited in Jellyfin"> ★</span> : null}
      {item.libraryName ? (
        <span className="ml-2 text-xs text-[var(--color-ink-dim)]">{item.libraryName}</span>
      ) : null}
    </>
  )
}

const CELL = 'px-4 py-2 text-[var(--color-ink-dim)]'

/** Per-row state of the "queue removal" button. Absent = never pressed. */
type QueueState = Record<string, 'busy' | 'done'>

/**
 * Puts an item in the removal queue regardless of whether any rule thinks it is
 * stale. It creates a *candidate* — approval, a published announcement and the
 * notice period all still stand between this button and a deleted file, which
 * is why it does not ask for confirmation.
 */
function RemoveCell({
  id,
  status,
  onNominate,
}: {
  id: string
  status: 'busy' | 'done' | undefined
  onNominate: (id: string) => void
}) {
  if (status === 'done') {
    return <td className={`${CELL} text-right text-xs whitespace-nowrap`}>Queued ✓</td>
  }
  return (
    <td className="px-4 py-2 text-right">
      <button
        type="button"
        disabled={status === 'busy'}
        onClick={() => onNominate(id)}
        title="Add to the removal queue. Still needs approval and a published Leaving section before anything is deleted."
        className="rounded-md border border-[var(--color-line)] bg-[var(--color-surface-2)] px-2 py-0.5 text-xs whitespace-nowrap text-[var(--color-ink-dim)] transition-colors hover:text-[var(--color-ink)] disabled:opacity-50"
      >
        {status === 'busy' ? '…' : 'Queue removal'}
      </button>
    </td>
  )
}

/** One flat row: a movie, a series with no seasons cached, or a parentless season. */
function ItemRow({
  item,
  checked,
  onToggle,
  queue,
  onNominate,
}: {
  item: MediaItemWithStats
  checked: boolean
  onToggle: () => void
  queue: QueueState
  onNominate: (id: string) => void
}) {
  return (
    <tr className="border-b border-[var(--color-line)]/50 last:border-0">
      <td className="px-4 py-2">
        <input type="checkbox" checked={checked} onChange={onToggle} title="Add to collage preview" />
      </td>
      <td className="px-4 py-2">
        <TitleCell item={item} />
      </td>
      <td className={CELL}>{item.kind}</td>
      <td className={CELL}>{fmtDate(item.dateCreated)}</td>
      <td className={CELL}>{item.stats ? item.stats.playsTotal : '—'}</td>
      <td className={CELL}>{fmtDate(item.stats?.lastPlayedAt ?? null)}</td>
      <td className={CELL}>{fmtBytes(item.sizeBytes)}</td>
      <RemoveCell id={item.id} status={queue[item.id]} onNominate={onNominate} />
    </tr>
  )
}

/**
 * A series and its seasons. The seasons live behind a dropdown because a flat
 * list of them is unreadable — a dozen rows all called "Season 1" with no show
 * name attached. The row's own checkbox picks the *series* (its poster); the
 * dropdown picks individual seasons, and the button label carries the count so
 * a collapsed row still says how many are ticked.
 */
function SeriesRow({
  entry,
  selection,
  onToggle,
  onToggleMany,
  queue,
  onNominate,
}: {
  entry: LibraryEntry
  selection: string[]
  onToggle: (id: string) => void
  onToggleMany: (ids: string[], on: boolean) => void
  queue: QueueState
  onNominate: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const seasonIds = entry.seasons.map((s) => s.id)
  const picked = seasonIds.filter((id) => selection.includes(id)).length
  const allPicked = picked === seasonIds.length
  // Newest addition anywhere in the group, not the series' own creation date: a
  // show from 2019 with a season added last week sorts to the top under "newest
  // first", and a 2019 date in this cell would read as a sorting bug.
  const addedAt =
    Math.max(entry.dateCreated ?? 0, ...entry.seasons.map((s) => s.dateCreated ?? 0)) || null

  return (
    <>
      <tr className={`border-b border-[var(--color-line)]/50 ${open ? '' : 'last:border-0'}`}>
        <td className="px-4 py-2">
          <input
            type="checkbox"
            checked={selection.includes(entry.id)}
            onChange={() => onToggle(entry.id)}
            title="Add the series to the collage preview"
          />
        </td>
        <td className="px-4 py-2">
          <TitleCell item={entry} />
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            className="mt-1 flex items-center gap-1.5 rounded-md border border-[var(--color-line)] bg-[var(--color-surface-2)] px-2 py-0.5 text-xs text-[var(--color-ink-dim)] transition-colors hover:text-[var(--color-ink)]"
          >
            <span className={`transition-transform ${open ? 'rotate-90' : ''}`}>▸</span>
            {picked > 0 ? (
              <span className="font-medium text-[var(--color-ink)]">
                {picked} of {seasonIds.length} seasons
              </span>
            ) : (
              <span>
                {seasonIds.length} season{seasonIds.length === 1 ? '' : 's'}
              </span>
            )}
          </button>
        </td>
        <td className={CELL}>series</td>
        <td
          className={CELL}
          title={
            entry.seasonsOnly
              ? 'Newest season added — the show itself is older, and did not match on its own'
              : 'Newest addition in this show'
          }
        >
          {fmtDate(addedAt)}
        </td>
        <td className={CELL}>{entry.stats ? entry.stats.playsTotal : '—'}</td>
        <td className={CELL}>{fmtDate(entry.stats?.lastPlayedAt ?? null)}</td>
        <td className={CELL}>{fmtBytes(entry.sizeBytes)}</td>
        <RemoveCell id={entry.id} status={queue[entry.id]} onNominate={onNominate} />
      </tr>
      {open ? (
        <tr className="border-b border-[var(--color-line)]/50 last:border-0">
          <td />
          <td colSpan={7} className="px-4 pb-3">
            <div className="rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-0)] p-2">
              <div className="flex items-center justify-between px-1 pb-1.5">
                <span className="text-xs tracking-wide text-[var(--color-ink-dim)] uppercase">Seasons</span>
                <button
                  type="button"
                  onClick={() => onToggleMany(seasonIds, !allPicked)}
                  className="text-xs text-[var(--color-accent)] hover:underline"
                >
                  {allPicked ? 'Clear all' : 'Select all'}
                </button>
              </div>
              <ul className="grid gap-0.5 sm:grid-cols-2 lg:grid-cols-3">
                {entry.seasons.map((season) => (
                  <li key={season.id}>
                    <label className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm hover:bg-[var(--color-surface-2)]">
                      <input
                        type="checkbox"
                        checked={selection.includes(season.id)}
                        onChange={() => onToggle(season.id)}
                      />
                      <span className="truncate">{season.title}</span>
                      <span className="ml-auto shrink-0 text-xs text-[var(--color-ink-dim)]">
                        {fmtDate(season.dateCreated)}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          </td>
        </tr>
      ) : null}
    </>
  )
}

export function LibraryPage({
  selection,
  onToggle,
  onToggleMany,
}: {
  selection: string[]
  onToggle: (id: string) => void
  onToggleMany: (ids: string[], on: boolean) => void
}) {
  const [q, setQ] = useState('')
  const [kind, setKind] = useState('')
  const [sort, setSort] = useState('added_desc')
  const [syncing, setSyncing] = useState(false)
  const [syncMsg, setSyncMsg] = useState<string | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)
  const [queue, setQueue] = useState<QueueState>({})
  const [queueError, setQueueError] = useState<string | null>(null)

  const status = useAsync(() => api.syncStatus(), [])
  const { data, error, loading, reload } = useAsync(
    () => api.library({ q, kind, sort, limit: 60 }),
    [q, kind, sort],
  )

  // The server rejects a duplicate with a 409, so the button stays pressable
  // after a failure — the error says why rather than the row going quiet.
  async function nominate(id: string) {
    setQueueError(null)
    setQueue((q) => ({ ...q, [id]: 'busy' }))
    try {
      await api.nominateRemoval({ mediaItemId: id })
      setQueue((q) => ({ ...q, [id]: 'done' }))
    } catch (e) {
      setQueue(({ [id]: _dropped, ...rest }) => rest)
      setQueueError(e instanceof Error ? e.message : String(e))
    }
  }

  async function runSync() {
    setSyncing(true)
    setSyncMsg(null)
    setSyncError(null)
    try {
      const s = await api.sync()
      setSyncMsg(
        `Scanned ${s.scanned} items — ${s.inserted} new, ${s.updated} updated, ${s.markedRemoved} gone (${(s.durationMs / 1000).toFixed(1)}s)` +
          (s.warnings.length ? `\n${s.warnings.join('\n')}` : ''),
      )
      reload()
      status.reload()
    } catch (e) {
      setSyncError(e instanceof Error ? e.message : String(e))
    } finally {
      setSyncing(false)
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-48 flex-1">
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search titles…" />
          </div>
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value)}
            className="rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-0)] px-3 py-2 text-sm"
          >
            <option value="">All types</option>
            <option value="movie">Movies</option>
            <option value="series">Series</option>
            <option value="season">Seasons</option>
          </select>
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value)}
            className="rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-0)] px-3 py-2 text-sm"
          >
            <option value="added_desc">Newest first</option>
            <option value="added_asc">Oldest first</option>
            <option value="title_asc">Title A–Z</option>
            <option value="plays_asc">Least played</option>
            <option value="plays_desc">Most played</option>
          </select>
          <Button variant="primary" onClick={runSync} disabled={syncing}>
            {syncing ? <Spinner /> : 'Sync from Jellyfin'}
          </Button>
        </div>
        <p className="mt-3 text-xs text-[var(--color-ink-dim)]">
          {status.data?.itemCount ?? 0} items cached
          {status.data?.lastRun?.startedAt
            ? ` · last sync ${new Date(status.data.lastRun.startedAt).toLocaleString()}`
            : ' · never synced'}
        </p>
        {syncMsg ? (
          <div className="mt-3">
            <Banner kind="ok">
              <span className="whitespace-pre-wrap">{syncMsg}</span>
            </Banner>
          </div>
        ) : null}
        {syncError ? (
          <div className="mt-3">
            <Banner kind="error">{syncError}</Banner>
          </div>
        ) : null}
      </Card>

      {queueError ? <Banner kind="error">{queueError}</Banner> : null}
      {error ? <Banner kind="error">{error.message}</Banner> : null}
      {loading && !data ? <Spinner /> : null}

      {data ? (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="border-b border-[var(--color-line)] text-left text-xs tracking-wide text-[var(--color-ink-dim)] uppercase">
              <tr>
                <th className="w-10 px-4 py-3" />
                <th className="px-4 py-3">Title</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Added</th>
                <th className="px-4 py-3">Plays</th>
                <th className="px-4 py-3">Last played</th>
                <th className="px-4 py-3">Size</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {data.items.map((entry: LibraryEntry) =>
                entry.seasons.length > 0 ? (
                  <SeriesRow
                    key={entry.id}
                    entry={entry}
                    selection={selection}
                    onToggle={onToggle}
                    onToggleMany={onToggleMany}
                    queue={queue}
                    onNominate={nominate}
                  />
                ) : (
                  <ItemRow
                    key={entry.id}
                    item={entry}
                    checked={selection.includes(entry.id)}
                    onToggle={() => onToggle(entry.id)}
                    queue={queue}
                    onNominate={nominate}
                  />
                ),
              )}
            </tbody>
          </table>
          {data.items.length === 0 ? (
            <p className="px-4 py-6 text-sm text-[var(--color-ink-dim)]">
              Nothing cached yet — run a sync from Jellyfin.
            </p>
          ) : null}
        </Card>
      ) : null}

      <p className="text-xs text-[var(--color-ink-dim)]">
        Play counts stay empty until the Jellystat sync lands (milestone 5). Tick rows to build a collage in the
        Collage tab. Seasons sit in the dropdown on their show's row — the dropdown lists every season of the
        show, not only the ones matching the filter above. "Queue removal" adds an item to the retention queue
        whatever the rules think of it; it still has to be approved and announced in a newsletter before the
        executor will touch it.
      </p>
    </div>
  )
}
