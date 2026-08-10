import { useState } from 'react'
import { ApiError, api } from '../api.js'
import { Banner, Button, Card, Field, Input } from '../components/ui.js'

/**
 * Change password. Signing out stays in the header — it is an action, not a
 * setting, and it must be reachable without going three clicks deep.
 */
export function AccountPage() {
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

  return (
    <div className="max-w-sm space-y-4">
      <Card>
        <h3 className="mb-1 font-semibold">Change password</h3>
        <p className="mb-4 text-xs text-[var(--color-ink-dim)]">
          Other sessions are signed out; this one stays. Stored connection secrets are unaffected — they are
          encrypted with <code>APP_SECRET</code>, not with your password.
        </p>
        <form onSubmit={changePassword} className="space-y-3">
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
            <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
          </Field>
          <Button type="submit" variant="primary" disabled={busy || !current || !next}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </form>
      </Card>
    </div>
  )
}
