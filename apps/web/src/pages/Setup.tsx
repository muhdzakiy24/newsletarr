import { useState } from 'react'
import {
  CONNECTION_META,
  PASSWORD_MIN,
  REQUIRED_CONNECTIONS,
  type AuthState,
  type ConnectionKind,
  type ProbeResult,
} from '@newsletarr/shared'
import { ApiError, api } from '../api.js'
import { Banner, Button, Field, Input, Spinner, StatusDot } from '../components/ui.js'

/**
 * First-run wizard: admin → Jellyfin → optional services → Discord → done.
 *
 * Only step 1 has an endpoint of its own (`POST /api/setup/admin`, public while
 * no admin exists). Everything after it reuses the same connection and Discord
 * endpoints the settings pages use, so there is no second code path that can
 * drift — the wizard is a guided route through the normal API.
 */

const STEPS = ['admin', 'jellyfin', 'services', 'discord', 'done'] as const
type Step = (typeof STEPS)[number]

const STEP_LABELS: Record<Step, string> = {
  admin: 'Admin',
  jellyfin: 'Jellyfin',
  services: 'Optional',
  discord: 'Discord',
  done: 'Done',
}

const OPTIONAL_KINDS = (Object.keys(CONNECTION_META) as ConnectionKind[]).filter(
  (k) => !REQUIRED_CONNECTIONS.includes(k),
)

function errorText(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Could not reach the server.'
}

function Stepper({ current }: { current: Step }) {
  const index = STEPS.indexOf(current)
  return (
    <ol className="mb-7 flex items-center justify-center gap-2 text-xs">
      {STEPS.map((step, i) => {
        const state = i < index ? 'done' : i === index ? 'active' : 'todo'
        return (
          <li key={step} className="flex items-center gap-2">
            <span
              className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${
                state === 'active'
                  ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/15 text-[var(--color-ink)]'
                  : state === 'done'
                    ? 'border-[#2b5c3a] bg-[#16281c] text-[#a1f0b8]'
                    : 'border-[var(--color-line)] text-[var(--color-ink-dim)]'
              }`}
            >
              {state === 'done' ? <span aria-hidden>✓</span> : <span aria-hidden>{i + 1}</span>}
              {STEP_LABELS[step]}
            </span>
            {i < STEPS.length - 1 ? <span className="text-[var(--color-ink-dim)]">→</span> : null}
          </li>
        )
      })}
    </ol>
  )
}

function Shell({ title, blurb, children }: { title: string; blurb: string; children: React.ReactNode }) {
  return (
    <>
      <div className="mb-5">
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="mt-1 text-sm text-[var(--color-ink-dim)]">{blurb}</p>
      </div>
      {children}
    </>
  )
}

/** Reused by the Jellyfin step and every optional service. */
function ConnectionForm({
  kind,
  onSaved,
}: {
  kind: ConnectionKind
  onSaved?: (ok: boolean) => void
}) {
  const meta = CONNECTION_META[kind]
  const [baseUrl, setBaseUrl] = useState('')
  const [secret, setSecret] = useState('')
  const [probe, setProbe] = useState<ProbeResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'test' | 'save' | null>(null)
  const [saved, setSaved] = useState(false)

  const canSubmit = (!meta.needsBaseUrl || baseUrl.trim().length > 0) && secret.trim().length > 0

  const test = async () => {
    setBusy('test')
    setError(null)
    setProbe(null)
    try {
      setProbe(await api.testConnection(kind, { baseUrl: baseUrl.trim(), secret: secret.trim() }))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const save = async () => {
    setBusy('save')
    setError(null)
    try {
      await api.saveConnection(kind, { baseUrl: baseUrl.trim(), secret: secret.trim(), enabled: true, extra: {} })
      // Probe the stored credential so the row's health is populated immediately,
      // exactly as saving from Settings → Connections would.
      let ok = true
      try {
        const result = await api.testConnection(kind)
        setProbe(result)
        ok = result.ok
      } catch {
        ok = false
      }
      setSaved(true)
      onSaved?.(ok)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-3">
      {meta.needsBaseUrl ? (
        <Field label="Base URL" hint="Include the scheme, e.g. http://192.168.0.10:8096">
          <Input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="http://localhost:8096"
            autoComplete="off"
          />
        </Field>
      ) : null}

      <Field label={meta.secretLabel}>
        <Input
          type="password"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          autoComplete="off"
          placeholder="Paste it here"
        />
      </Field>

      {error ? <Banner kind="error">{error}</Banner> : null}
      {probe ? (
        <Banner kind={probe.ok ? 'ok' : 'error'}>
          <span className="inline-flex items-center gap-2">
            <StatusDot ok={probe.ok} />
            {probe.ok ? (probe.detail ?? 'Connected.') : (probe.error ?? 'Failed.')}
            <span className="text-[var(--color-ink-dim)]">{probe.latencyMs}ms</span>
          </span>
        </Banner>
      ) : null}

      <div className="flex items-center gap-2">
        <Button onClick={test} disabled={!canSubmit || busy !== null}>
          {busy === 'test' ? 'Testing…' : 'Test'}
        </Button>
        <Button variant="primary" onClick={save} disabled={!canSubmit || busy !== null}>
          {busy === 'save' ? 'Saving…' : saved ? 'Saved' : 'Save'}
        </Button>
        {busy ? <Spinner /> : null}
      </div>
    </div>
  )
}

function AdminStep({ onDone }: { onDone: (state: AuthState) => void }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const mismatch = confirm.length > 0 && password !== confirm
  const tooShort = password.length > 0 && password.length < PASSWORD_MIN
  const ready = username.length >= 3 && password.length >= PASSWORD_MIN && password === confirm

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!ready || busy) return
    setBusy(true)
    setError(null)
    try {
      onDone(await api.createAdmin(username, password))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell
      title="Create the admin account"
      blurb="This is the only account. There is no password reset — store it somewhere you trust."
    >
      <form onSubmit={submit} className="space-y-4">
        {error ? <Banner kind="error">{error}</Banner> : null}

        <Field label="Username" hint="Letters, numbers, dot, dash and underscore.">
          <Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus />
        </Field>

        <Field label="Password" hint={`At least ${PASSWORD_MIN} characters.`}>
          <Input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
          />
        </Field>

        <Field label="Confirm password">
          <Input
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
          />
        </Field>

        {tooShort ? <Banner kind="warn">Password must be at least {PASSWORD_MIN} characters.</Banner> : null}
        {mismatch ? <Banner kind="warn">Passwords do not match.</Banner> : null}

        <div className="flex items-center gap-3">
          <Button type="submit" variant="primary" disabled={!ready || busy}>
            {busy ? 'Creating…' : 'Create account'}
          </Button>
          {busy ? <Spinner /> : null}
        </div>
      </form>
    </Shell>
  )
}

function DiscordStep({ onNext, onSkip }: { onNext: () => void; onSkip: () => void }) {
  const [label, setLabel] = useState('Newsletter')
  const [webhookUrl, setWebhookUrl] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<{ id: string; name: string | null } | null>(null)
  const [helloSent, setHelloSent] = useState(false)

  const create = async () => {
    setBusy(true)
    setError(null)
    try {
      const target = await api.createTarget({ label: label.trim(), webhookUrl: webhookUrl.trim(), enabled: true })
      setCreated({ id: target.id, name: target.webhookName })
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const hello = async () => {
    if (!created) return
    setBusy(true)
    setError(null)
    try {
      await api.helloTarget(created.id)
      setHelloSent(true)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell
      title="Where should newsletters go?"
      blurb="Paste a Discord webhook URL. In Discord: Channel settings → Integrations → Webhooks → New Webhook → Copy URL."
    >
      <div className="space-y-3">
        <Field label="Label" hint="Just for your reference in the Channels list.">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} />
        </Field>

        <Field label="Webhook URL" hint="Stored encrypted, and never shown again after this.">
          <Input
            type="password"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            placeholder="https://discord.com/api/webhooks/…"
            autoComplete="off"
          />
        </Field>

        {error ? <Banner kind="error">{error}</Banner> : null}
        {created ? (
          <Banner kind="ok">
            Connected{created.name ? ` to “${created.name}”` : ''}.
            {helloSent ? ' Test message posted — check the channel.' : ''}
          </Banner>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          {created ? (
            <>
              <Button onClick={hello} disabled={busy}>
                {busy ? 'Posting…' : helloSent ? 'Post again' : 'Post a test message'}
              </Button>
              <Button variant="primary" onClick={onNext} disabled={busy}>
                Continue
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="primary"
                onClick={create}
                disabled={busy || !label.trim() || !webhookUrl.trim()}
              >
                {busy ? 'Connecting…' : 'Connect'}
              </Button>
              <Button variant="ghost" onClick={onSkip} disabled={busy}>
                Skip for now
              </Button>
            </>
          )}
          {busy ? <Spinner /> : null}
        </div>
      </div>
    </Shell>
  )
}

export function SetupPage({ state, onState }: { state: AuthState; onState: (state: AuthState) => void }) {
  // A half-finished setup (admin exists, wizard never dismissed) resumes at the
  // first step that still has work rather than asking to create a second admin.
  const [step, setStep] = useState<Step>(state.configured ? 'jellyfin' : 'admin')
  const [jellyfinSaved, setJellyfinSaved] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const go = (next: Step) => {
    setError(null)
    setStep(next)
  }

  const finish = async () => {
    setFinishing(true)
    setError(null)
    try {
      onState(await api.completeSetup())
    } catch (err) {
      setError(errorText(err))
      setFinishing(false)
    }
  }

  return (
    <div className="mx-auto max-w-xl px-5 py-10">
      <div className="mb-7 text-center">
        <h1 className="text-2xl font-bold tracking-tight">Newsletarr</h1>
        <p className="mt-1 text-xs text-[var(--color-ink-dim)]">First-run setup</p>
      </div>

      <Stepper current={step} />

      <div className="rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-1)] p-6">
        {error ? (
          <div className="mb-4">
            <Banner kind="error">{error}</Banner>
          </div>
        ) : null}

        {step === 'admin' ? (
          <AdminStep
            onDone={(next) => {
              onState(next)
              go('jellyfin')
            }}
          />
        ) : null}

        {step === 'jellyfin' ? (
          <Shell
            title="Connect Jellyfin"
            blurb={CONNECTION_META.jellyfin.purpose + ' This is the one connection Newsletarr cannot run without.'}
          >
            <ConnectionForm kind="jellyfin" onSaved={() => setJellyfinSaved(true)} />
            <div className="mt-5 flex items-center gap-2 border-t border-[var(--color-line)] pt-4">
              <Button variant="primary" onClick={() => go('services')} disabled={!jellyfinSaved}>
                Continue
              </Button>
              {!jellyfinSaved ? (
                <span className="text-xs text-[var(--color-ink-dim)]">Save the connection to continue.</span>
              ) : null}
            </div>
          </Shell>
        ) : null}

        {step === 'services' ? (
          <Shell
            title="Optional services"
            blurb="Each one adds exactly one capability. Skip any of them — Newsletarr degrades gracefully, and you can add them later under Settings → Connections."
          >
            <div className="space-y-3">
              {OPTIONAL_KINDS.map((kind) => (
                <details
                  key={kind}
                  className="rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-0)] p-3"
                >
                  <summary className="cursor-pointer text-sm font-medium">
                    {CONNECTION_META[kind].label}
                    <span className="ml-2 font-normal text-[var(--color-ink-dim)]">
                      {CONNECTION_META[kind].purpose}
                    </span>
                  </summary>
                  <div className="mt-3">
                    <ConnectionForm kind={kind} />
                  </div>
                </details>
              ))}
            </div>
            <div className="mt-5 flex items-center gap-2 border-t border-[var(--color-line)] pt-4">
              <Button variant="primary" onClick={() => go('discord')}>
                Continue
              </Button>
              <Button variant="ghost" onClick={() => go('discord')}>
                Skip all
              </Button>
            </div>
          </Shell>
        ) : null}

        {step === 'discord' ? <DiscordStep onNext={() => go('done')} onSkip={() => go('done')} /> : null}

        {step === 'done' ? (
          <Shell title="You're set up" blurb="Newsletarr is ready. A few things worth knowing:">
            <ul className="mb-5 space-y-2 text-sm text-[var(--color-ink-dim)]">
              <li>
                <span className="text-[var(--color-ink)]">Sync your library</span> from the Library tab — nothing
                appears until the first pull from Jellyfin.
              </li>
              <li>
                <span className="text-[var(--color-ink)]">Deletion is dry-run by default.</span> Removals are
                announced and logged but never executed until you turn{' '}
                <code className="text-[var(--color-ink)]">DELETE_DRY_RUN</code> off.
              </li>
              <li>
                <span className="text-[var(--color-ink)]">There is no password reset.</span> Change it any time from
                the header menu.
              </li>
            </ul>
            <div className="flex items-center gap-3">
              <Button variant="primary" onClick={finish} disabled={finishing}>
                {finishing ? 'Finishing…' : 'Go to Newsletarr'}
              </Button>
              {finishing ? <Spinner /> : null}
            </div>
          </Shell>
        ) : null}
      </div>

      {step !== 'admin' && step !== 'done' ? (
        <p className="mt-4 text-center text-xs text-[var(--color-ink-dim)]">
          <button className="underline hover:text-[var(--color-ink)]" onClick={finish} disabled={finishing}>
            Skip the rest of setup
          </button>
        </p>
      ) : null}
    </div>
  )
}
