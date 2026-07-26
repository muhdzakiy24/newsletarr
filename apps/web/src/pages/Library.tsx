import { useState } from 'react'
import type { MediaItemWithStats } from '@newsletarr/shared'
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

export function LibraryPage({
  selection,
  onToggle,
}: {
  selection: string[]
  onToggle: (id: string) => void
}) {
  const [q, setQ] = useState('')
  const [kind, setKind] = useState('')
  const [sort, setSort] = useState('added_desc')
  const [syncing, setSyncing] = useState(false)
  const [syncMsg, setSyncMsg] = useState<string | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)

  const status = useAsync(() => api.syncStatus(), [])
  const { data, error, loading, reload } = useAsync(
    () => api.library({ q, kind, sort, limit: 60 }),
    [q, kind, sort],
  )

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
              </tr>
            </thead>
            <tbody>
              {data.items.map((item: MediaItemWithStats) => (
                <tr key={item.id} className="border-b border-[var(--color-line)]/50 last:border-0">
                  <td className="px-4 py-2">
                    <input
                      type="checkbox"
                      checked={selection.includes(item.id)}
                      onChange={() => onToggle(item.id)}
                      title="Add to collage preview"
                    />
                  </td>
                  <td className="px-4 py-2">
                    <span className="font-medium">{item.title}</span>
                    {item.year ? <span className="text-[var(--color-ink-dim)]"> ({item.year})</span> : null}
                    {item.isFavorite ? <span title="Favorited in Jellyfin"> ★</span> : null}
                    {item.libraryName ? (
                      <span className="ml-2 text-xs text-[var(--color-ink-dim)]">{item.libraryName}</span>
                    ) : null}
                  </td>
                  <td className="px-4 py-2 text-[var(--color-ink-dim)]">{item.kind}</td>
                  <td className="px-4 py-2 text-[var(--color-ink-dim)]">
                    {item.dateCreated ? new Date(item.dateCreated).toLocaleDateString() : '—'}
                  </td>
                  <td className="px-4 py-2 text-[var(--color-ink-dim)]">
                    {item.stats ? item.stats.playsTotal : '—'}
                  </td>
                  <td className="px-4 py-2 text-[var(--color-ink-dim)]">
                    {item.stats?.lastPlayedAt ? new Date(item.stats.lastPlayedAt).toLocaleDateString() : '—'}
                  </td>
                  <td className="px-4 py-2 text-[var(--color-ink-dim)]">{fmtBytes(item.sizeBytes)}</td>
                </tr>
              ))}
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
        Collage tab.
      </p>
    </div>
  )
}
