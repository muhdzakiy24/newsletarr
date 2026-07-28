import { useEffect, useState } from 'react'
import type { AuthState, SessionUser } from '@newsletarr/shared'
import { ApiError, UNAUTHENTICATED_EVENT, api, useAsync } from './api.js'
import { Banner, Button, Field, Input, Spinner, StatusDot } from './components/ui.js'
import { ConnectionsPage } from './pages/Connections.js'
import { ChannelsPage } from './pages/Channels.js'
import { LibraryPage } from './pages/Library.js'
import { CollagePage } from './pages/Collage.js'
import { NewsletterPage } from './pages/Newsletter.js'
import { RetentionPage } from './pages/Retention.js'
import { LoginPage } from './pages/Login.js'
import { SetupPage } from './pages/Setup.js'

const TABS = [
  { id: 'connections', label: 'Connections' },
  { id: 'channels', label: 'Channels' },
  { id: 'library', label: 'Library' },
  { id: 'collage', label: 'Collage' },
  { id: 'newsletter', label: 'Newsletters' },
  { id: 'retention', label: 'Leaving queue' },
] as const

type TabId = (typeof TABS)[number]['id']

/** Still to come: Upcoming (milestone 6). */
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

function AccountMenu({ user, onSignedOut }: { user: SessionUser; onSignedOut: (state: AuthState) => void }) {
  const [open, setOpen] = useState(false)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setMessage(null)
    try {
      const res = await api.changePassword(current, next)
      setCurrent('')
      setNext('')
      setMessage({
        kind: 'ok',
        text: res.sessionsRevoked
          ? `Password changed. ${res.sessionsRevoked} other session(s) signed out.`
          : 'Password changed.',
      })
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : 'Could not reach the server.' })
    } finally {
      setBusy(false)
    }
  }

  const signOut = async () => {
    try {
      onSignedOut(await api.logout())
    } catch {
      // Logging out is best-effort; drop the local session either way.
      onSignedOut({ configured: true, authenticated: false, setupComplete: true, user: null })
    }
  }

  return (
    <div className="relative">
      <div className="flex items-center gap-2">
        <button
          onClick={() => setOpen((v) => !v)}
          className="rounded-lg border border-[var(--color-line)] px-2 py-1 text-xs hover:bg-[var(--color-surface-2)]"
        >
          {user.username}
        </button>
        <Button variant="ghost" onClick={signOut}>
          Sign out
        </Button>
      </div>

      {open ? (
        <form
          onSubmit={changePassword}
          className="absolute right-0 z-10 mt-2 w-72 space-y-3 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-1)] p-4 shadow-xl"
        >
          <p className="text-xs font-semibold tracking-wide text-[var(--color-ink-dim)] uppercase">
            Change password
          </p>
          {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
          <Field label="Current password">
            <Input
              type="password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              autoComplete="current-password"
            />
          </Field>
          <Field label="New password">
            <Input
              type="password"
              value={next}
              onChange={(e) => setNext(e.target.value)}
              autoComplete="new-password"
            />
          </Field>
          <div className="flex items-center gap-2">
            <Button type="submit" variant="primary" disabled={busy || !current || !next}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Close
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  )
}

function Dashboard({ user, onSignedOut }: { user: SessionUser; onSignedOut: (state: AuthState) => void }) {
  const [tab, setTab] = useState<TabId>('connections')
  const [selection, setSelection] = useState<string[]>([])
  const health = useAsync(() => api.health(), [])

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
          <AccountMenu user={user} onSignedOut={onSignedOut} />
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

      {tab === 'connections' ? <ConnectionsPage /> : null}
      {tab === 'channels' ? <ChannelsPage /> : null}
      {tab === 'library' ? (
        <LibraryPage selection={selection} onToggle={toggle} onToggleMany={setMany} />
      ) : null}
      {tab === 'collage' ? <CollagePage selection={selection} onClear={() => setSelection([])} /> : null}
      {tab === 'newsletter' ? <NewsletterPage /> : null}
      {tab === 'retention' ? <RetentionPage /> : null}
    </div>
  )
}
