import { useState } from 'react'
import type { AuthState } from '@newsletarr/shared'
import { ApiError, api } from '../api.js'
import { Banner, Button, Field, Input, Spinner } from '../components/ui.js'

export function LoginPage({ onAuthenticated }: { onAuthenticated: (state: AuthState) => void }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      onAuthenticated(await api.login(username, password))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not reach the server.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-5 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-7 text-center">
          <h1 className="text-2xl font-bold tracking-tight">Newsletarr</h1>
          <p className="mt-1 text-xs text-[var(--color-ink-dim)]">
            Netflix-style posts to Discord — new, leaving, and upcoming.
          </p>
        </div>

        <form
          onSubmit={submit}
          className="space-y-4 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-1)] p-6"
        >
          {error ? <Banner kind="error">{error}</Banner> : null}

          <Field label="Username">
            <Input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              autoFocus
              required
            />
          </Field>

          <Field label="Password">
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </Field>

          <div className="flex items-center gap-3 pt-1">
            <Button type="submit" variant="primary" disabled={busy || !username || !password}>
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
            {busy ? <Spinner /> : null}
          </div>
        </form>
      </div>
    </div>
  )
}
