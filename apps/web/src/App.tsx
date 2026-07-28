import { useEffect, useState } from 'react'
import type { AuthState, SessionUser } from '@newsletarr/shared'
import { UNAUTHENTICATED_EVENT, api, useAsync } from './api.js'
import { Banner, Button, Spinner, StatusDot } from './components/ui.js'
import { LibraryPage } from './pages/Library.js'
import { CollagePage } from './pages/Collage.js'
import { NewsletterPage } from './pages/Newsletter.js'
import { RetentionPage } from './pages/Retention.js'
import { SettingsPage } from './pages/Settings.js'
import { LoginPage } from './pages/Login.js'
import { SetupPage } from './pages/Setup.js'

const TABS = [
  { id: 'library', label: 'Library' },
  { id: 'collage', label: 'Collage' },
  { id: 'newsletter', label: 'Newsletters' },
  { id: 'retention', label: 'Leaving queue' },
  { id: 'settings', label: 'Settings' },
] as const

type TabId = (typeof TABS)[number]['id']

/** Nothing pending: every roadmap tab now has a page behind it. */
const PLANNED: string[] = []

/**
 * Three screens behind one gate: the wizard until an admin exists and setup has
 * been dismissed, the login form until there is a session, then the app. Decided
 * from a single `/api/auth/state` call so there is no flash of the wrong screen.
 */
export function App() {
  const { data, error, loading } = useAsync(() => api.authState(), [])
  const [override, setOverride] = useState<AuthState | null>(null)
  const state = override ?? data

  // A session that expires mid-session (or is revoked by a password change on
  // another device) surfaces as a 401 on whatever call happens next.
  useEffect(() => {
    const onUnauthenticated = () =>
      setOverride((prev) =>
        prev || data ? { ...(prev ?? (data as AuthState)), authenticated: false, user: null } : null,
      )
    window.addEventListener(UNAUTHENTICATED_EVENT, onUnauthenticated)
    return () => window.removeEventListener(UNAUTHENTICATED_EVENT, onUnauthenticated)
  }, [data])

  if (loading && !state) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner />
      </div>
    )
  }

  if (!state) {
    return (
      <div className="mx-auto max-w-md px-5 py-16">
        <Banner kind="error">Cannot reach the API{error ? `: ${error.message}` : '.'}</Banner>
      </div>
    )
  }

  if (!state.configured || !state.setupComplete) {
    return <SetupPage state={state} onState={setOverride} />
  }

  if (!state.authenticated || !state.user) {
    return <LoginPage onAuthenticated={setOverride} />
  }

  return <Dashboard user={state.user} onSignedOut={setOverride} />
}

function Dashboard({ user, onSignedOut }: { user: SessionUser; onSignedOut: (state: AuthState) => void }) {
  const [tab, setTab] = useState<TabId>('library')
  const [selection, setSelection] = useState<string[]>([])
  const health = useAsync(() => api.health(), [])

  const signOut = async () => {
    try {
      onSignedOut(await api.logout())
    } catch {
      // Logging out is best-effort; drop the local session either way.
      onSignedOut({ configured: true, authenticated: false, setupComplete: true, user: null })
    }
  }

  const toggle = (id: string) =>
    setSelection((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))

  /** Bulk form of `toggle`, for "select all seasons" — one state update, not one per id. */
  const setMany = (ids: string[], on: boolean) =>
    setSelection((prev) => {
      const rest = prev.filter((x) => !ids.includes(x))
      return on ? [...rest, ...ids] : rest
    })

  return (
    <div className="mx-auto max-w-6xl px-5 py-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold">Newsletarr</h1>
          <p className="text-xs text-[var(--color-ink-dim)]">
            Netflix-style monthly posts to Discord — new, leaving, and upcoming.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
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
          <div className="flex items-center gap-2">
            <span className="text-xs text-[var(--color-ink-dim)]">{user.username}</span>
            <Button variant="ghost" onClick={signOut}>
              Sign out
            </Button>
          </div>
        </div>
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

      {tab === 'library' ? (
        <LibraryPage selection={selection} onToggle={toggle} onToggleMany={setMany} />
      ) : null}
      {tab === 'collage' ? <CollagePage selection={selection} onClear={() => setSelection([])} /> : null}
      {tab === 'newsletter' ? <NewsletterPage /> : null}
      {tab === 'retention' ? <RetentionPage /> : null}
      {tab === 'settings' ? <SettingsPage /> : null}
    </div>
  )
}
