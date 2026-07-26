import { useState } from 'react'
import type { ProbeResult } from '@newsletarr/shared'
import { api, useAsync } from '../api.js'
import { Banner, Button, Card, Field, Input, Spinner, StatusDot } from '../components/ui.js'

export function ChannelsPage() {
  const { data, error, loading, reload } = useAsync(() => api.targets(), [])
  const [label, setLabel] = useState('')
  const [webhookUrl, setWebhookUrl] = useState('')
  const [threadId, setThreadId] = useState('')
  const [username, setUsername] = useState('')
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [probes, setProbes] = useState<Record<string, ProbeResult>>({})

  async function create() {
    setBusy(true)
    setFormError(null)
    try {
      await api.createTarget({
        label,
        webhookUrl,
        threadId: threadId || null,
        username: username || null,
        enabled: true,
      })
      setLabel('')
      setWebhookUrl('')
      setThreadId('')
      setUsername('')
      reload()
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <h3 className="mb-1 font-semibold">Add a channel</h3>
        <p className="mb-4 max-w-prose text-xs text-[var(--color-ink-dim)]">
          Create the webhook in Discord under <em>Channel Settings → Integrations → Webhooks</em>, then paste its URL
          here. The URL is a bearer credential — it is encrypted at rest and never sent back to this page.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Label">
            <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="#media-announcements" />
          </Field>
          <Field label="Webhook URL">
            <Input
              type="password"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="https://discord.com/api/webhooks/…"
              autoComplete="off"
            />
          </Field>
          <Field label="Thread ID" hint="Optional — post into a thread instead of the channel">
            <Input value={threadId} onChange={(e) => setThreadId(e.target.value)} placeholder="" />
          </Field>
          <Field label="Override username" hint="Optional display name for the posts">
            <Input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Jellyfin" />
          </Field>
        </div>
        <div className="mt-4">
          <Button variant="primary" onClick={create} disabled={busy || !label || !webhookUrl}>
            {busy ? <Spinner /> : 'Add channel'}
          </Button>
        </div>
        {formError ? (
          <div className="mt-3">
            <Banner kind="error">{formError}</Banner>
          </div>
        ) : null}
      </Card>

      {loading && !data ? <Spinner /> : null}
      {error ? <Banner kind="error">{error.message}</Banner> : null}

      {(data ?? []).map((t) => (
        <Card key={t.id}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <StatusDot ok={t.lastCheckOk} />
                <span className="font-semibold">{t.label}</span>
              </div>
              <p className="mt-1 text-xs text-[var(--color-ink-dim)]">
                webhook {t.webhookName ?? '—'} · channel {t.channelId ?? '—'}
                {t.threadId ? ` · thread ${t.threadId}` : ''}
              </p>
            </div>
            <div className="flex gap-2">
              <Button
                onClick={async () => {
                  const r = await api.testTarget(t.id)
                  setProbes((p) => ({ ...p, [t.id]: r }))
                  reload()
                }}
              >
                Test
              </Button>
              <Button
                onClick={async () => {
                  await api.helloTarget(t.id)
                  setProbes((p) => ({
                    ...p,
                    [t.id]: { ok: true, detail: 'Test message posted to the channel.', error: null, latencyMs: 0 },
                  }))
                }}
              >
                Send test post
              </Button>
              <Button
                variant="danger"
                onClick={async () => {
                  await api.deleteTarget(t.id)
                  reload()
                }}
              >
                Remove
              </Button>
            </div>
          </div>
          {probes[t.id] ? (
            <div className="mt-3">
              <Banner kind={probes[t.id]!.ok ? 'ok' : 'error'}>
                {probes[t.id]!.detail ?? probes[t.id]!.error}
              </Banner>
            </div>
          ) : null}
        </Card>
      ))}

      {data && data.length === 0 ? (
        <p className="text-sm text-[var(--color-ink-dim)]">No channels yet.</p>
      ) : null}
    </div>
  )
}
