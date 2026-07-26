import { useState } from 'react'
import type { ConnectionKind, ProbeResult } from '@newsletarr/shared'
import { api, useAsync, type ConnectionRow } from '../api.js'
import { Banner, Button, Card, Field, Input, Spinner, StatusDot } from '../components/ui.js'

function ConnectionCard({ row, onChanged }: { row: ConnectionRow; onChanged: () => void }) {
  const [baseUrl, setBaseUrl] = useState(row.baseUrl)
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState<null | 'test' | 'save'>(null)
  const [probe, setProbe] = useState<ProbeResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  const kind = row.kind as ConnectionKind

  async function test() {
    setBusy('test')
    setError(null)
    try {
      // Send the form values so testing works before saving.
      setProbe(await api.testConnection(kind, { baseUrl, ...(secret ? { secret } : {}) }))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  async function save() {
    setBusy('save')
    setError(null)
    try {
      await api.saveConnection(kind, {
        baseUrl,
        ...(secret ? { secret } : {}),
        enabled: true,
        extra: row.extra,
      })
      setSecret('')
      onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Card>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <StatusDot ok={row.configured ? row.lastCheckOk : null} />
            <h3 className="font-semibold">{row.meta.label}</h3>
            {row.required ? (
              <span className="rounded bg-[#3a2f16] px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[#f0dda1] uppercase">
                required
              </span>
            ) : (
              <span className="text-[10px] tracking-wide text-[var(--color-ink-dim)] uppercase">optional</span>
            )}
          </div>
          <p className="mt-1 max-w-prose text-xs text-[var(--color-ink-dim)]">{row.meta.purpose}</p>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {row.meta.needsBaseUrl ? (
          <Field label="Base URL" hint="e.g. http://10.0.0.5:8096 — no trailing slash needed">
            <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://host:port" />
          </Field>
        ) : null}
        <Field
          label={row.meta.secretLabel}
          hint={row.hasSecret ? 'Stored and encrypted. Leave blank to keep it.' : 'Required'}
        >
          <Input
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder={row.hasSecret ? '••••••••  (unchanged)' : ''}
            autoComplete="off"
          />
        </Field>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button onClick={test} disabled={busy !== null}>
          {busy === 'test' ? <Spinner /> : 'Test'}
        </Button>
        <Button variant="primary" onClick={save} disabled={busy !== null}>
          {busy === 'save' ? <Spinner /> : 'Save'}
        </Button>
        {row.configured ? (
          <Button
            variant="danger"
            onClick={async () => {
              await api.deleteConnection(kind)
              onChanged()
            }}
            disabled={busy !== null}
          >
            Remove
          </Button>
        ) : null}
        {row.lastCheckAt && !probe ? (
          <span className="text-xs text-[var(--color-ink-dim)]">
            last checked {new Date(row.lastCheckAt).toLocaleString()}
          </span>
        ) : null}
      </div>

      {probe ? (
        <div className="mt-3">
          <Banner kind={probe.ok ? 'ok' : 'error'}>
            <span className="font-medium">{probe.ok ? 'Connected' : 'Failed'}</span>
            {' — '}
            <span className="whitespace-pre-wrap">{probe.detail ?? probe.error}</span>
            <span className="text-[var(--color-ink-dim)]"> ({probe.latencyMs} ms)</span>
          </Banner>
        </div>
      ) : null}
      {!probe && row.configured && row.lastCheckOk === false && row.lastCheckError ? (
        <div className="mt-3">
          <Banner kind="error">{row.lastCheckError}</Banner>
        </div>
      ) : null}
      {error ? (
        <div className="mt-3">
          <Banner kind="error">{error}</Banner>
        </div>
      ) : null}
    </Card>
  )
}

export function ConnectionsPage() {
  const { data, error, loading, reload } = useAsync(() => api.connections(), [])

  if (loading && !data) return <Spinner />
  if (error) return <Banner kind="error">{error.message}</Banner>

  return (
    <div className="space-y-4">
      <p className="max-w-prose text-sm text-[var(--color-ink-dim)]">
        Only Jellyfin is required. Each optional service adds one capability — Jellystat is what makes retention
        rules trustworthy, and the *arrs are what give "Upcoming" real dates.
      </p>
      {(data ?? []).map((row) => (
        <ConnectionCard key={row.kind} row={row} onChanged={reload} />
      ))}
    </div>
  )
}
