import { useState } from 'react'
import { api, useAsync } from './api.js'
import { Banner, StatusDot } from './components/ui.js'
import { ConnectionsPage } from './pages/Connections.js'
import { ChannelsPage } from './pages/Channels.js'
import { LibraryPage } from './pages/Library.js'
import { CollagePage } from './pages/Collage.js'

const TABS = [
  { id: 'connections', label: 'Connections' },
  { id: 'channels', label: 'Channels' },
  { id: 'library', label: 'Library' },
  { id: 'collage', label: 'Collage' },
] as const

type TabId = (typeof TABS)[number]['id']

/** Milestone 1 shell. Newsletters, retention queue and issue history land in 3–5. */
const PLANNED = ['Newsletters', 'Leaving queue', 'History']

export function App() {
  const [tab, setTab] = useState<TabId>('connections')
  const [selection, setSelection] = useState<string[]>([])
  const health = useAsync(() => api.health(), [])

  const toggle = (id: string) =>
    setSelection((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))

  return (
    <div className="mx-auto max-w-6xl px-5 py-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold">Newsletarr</h1>
          <p className="text-xs text-[var(--color-ink-dim)]">
            Netflix-style monthly posts to Discord — new, leaving, and upcoming.
          </p>
        </div>
        {health.data ? (
          <div className="flex items-center gap-3 text-xs text-[var(--color-ink-dim)]">
            <span className="flex items-center gap-1.5">
              <StatusDot ok={health.data.ok} />
              {health.data.ok ? 'Ready' : 'Setup incomplete'}
            </span>
            <span>TZ {health.data.timezone}</span>
            {health.data.deleteDryRun ? (
              <span className="rounded bg-[#3a2f16] px-1.5 py-0.5 font-semibold text-[#f0dda1]">DRY RUN</span>
            ) : null}
          </div>
        ) : null}
      </header>

      {health.error ? (
        <div className="mb-4">
          <Banner kind="error">Cannot reach the API: {health.error.message}</Banner>
        </div>
      ) : null}

      <nav className="mb-6 flex flex-wrap gap-1 border-b border-[var(--color-line)]">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
              tab === t.id
                ? 'border-[var(--color-accent)] text-[var(--color-ink)]'
                : 'border-transparent text-[var(--color-ink-dim)] hover:text-[var(--color-ink)]'
            }`}
          >
            {t.label}
            {t.id === 'collage' && selection.length > 0 ? (
              <span className="ml-1.5 rounded bg-[var(--color-accent)] px-1.5 py-0.5 text-[10px] text-white">
                {selection.length}
              </span>
            ) : null}
          </button>
        ))}
        {PLANNED.map((label) => (
          <span
            key={label}
            title="Not built yet"
            className="cursor-not-allowed px-3 py-2 text-sm text-[var(--color-ink-dim)]/40"
          >
            {label}
          </span>
        ))}
      </nav>

      {tab === 'connections' ? <ConnectionsPage /> : null}
      {tab === 'channels' ? <ChannelsPage /> : null}
      {tab === 'library' ? <LibraryPage selection={selection} onToggle={toggle} /> : null}
      {tab === 'collage' ? <CollagePage selection={selection} onClear={() => setSelection([])} /> : null}
    </div>
  )
}
