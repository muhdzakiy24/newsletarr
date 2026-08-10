import { useState } from 'react'
import type { Cadence, DiscordTargetPublic } from '@newsletarr/shared'
import { ApiError, api, useAsync } from '../api.js'
import { Banner, Button, Card, Field, Input, Select, Spinner } from '../components/ui.js'

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

const ordinal = (n: number) => {
  const suffix = n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'
  return `${n}${suffix}`
}

/** What the stored schedule means, in words, so nobody has to decode three numbers. */
function describe(t: DiscordTargetPublic): string {
  const when = t.scheduleCadence === 'weekly' ? WEEKDAYS[Math.min(t.scheduleDay, 7) - 1] : `the ${ordinal(t.scheduleDay)}`
  const at = `${String(t.scheduleHour).padStart(2, '0')}:00`
  return t.scheduleCadence === 'weekly' ? `Every ${when} at ${at}` : `Monthly on ${when} at ${at}`
}

function TargetSchedule({ target, onSaved }: { target: DiscordTargetPublic; onSaved: () => void }) {
  const [enabled, setEnabled] = useState(target.scheduleEnabled)
  const [cadence, setCadence] = useState<Cadence>(target.scheduleCadence)
  const [day, setDay] = useState(target.scheduleDay)
  const [hour, setHour] = useState(target.scheduleHour)
  const [refresh, setRefresh] = useState(target.scheduleRefresh)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const save = async () => {
    setBusy(true)
    setMessage(null)
    try {
      const updated = await api.updateTarget(target.id, {
        scheduleEnabled: enabled,
        scheduleCadence: cadence,
        scheduleDay: day,
        scheduleHour: hour,
        scheduleRefresh: refresh,
      })
      setMessage({ kind: 'ok', text: updated.scheduleEnabled ? `Saved — ${describe(updated)}.` : 'Saved — off.' })
      onSaved()
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">{target.label}</h3>
        <span className="text-xs text-[var(--color-ink-dim)]">
          {target.scheduleEnabled ? describe(target) : 'Manual sends only'}
        </span>
      </div>

      {message ? (
        <div className="mb-3">
          <Banner kind={message.kind}>{message.text}</Banner>
        </div>
      ) : null}

      <div className="space-y-3">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="accent-[var(--color-accent)]"
          />
          Publish automatically
        </label>

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Cadence">
            <Select value={cadence} onChange={(e) => setCadence(e.target.value as Cadence)}>
              <option value="monthly">Monthly</option>
              <option value="weekly">Weekly (Mon–Sun)</option>
            </Select>
          </Field>
          {cadence === 'weekly' ? (
            <Field label="Day">
              <Select value={day} onChange={(e) => setDay(+e.target.value)}>
                {WEEKDAYS.map((label, i) => (
                  <option key={label} value={i + 1}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label="Day of month" hint="1–28 — February has no 31st.">
              <Input type="number" min={1} max={28} value={day} onChange={(e) => setDay(+e.target.value)} />
            </Field>
          )}
          <Field label="Hour" hint="Server timezone.">
            <Input type="number" min={0} max={23} value={hour} onChange={(e) => setHour(+e.target.value)} />
          </Field>
        </div>

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={refresh}
            onChange={(e) => setRefresh(e.target.checked)}
            className="accent-[var(--color-accent)]"
          />
          Keep the post up to date as the period fills up
        </label>
        <p className="text-xs text-[var(--color-ink-dim)]">
          With this on, the same message is edited once a day for the rest of the period, so titles that land later
          still appear in the post people have already read. With it off, the issue is posted once and left alone.
        </p>

        <Button variant="primary" onClick={save} disabled={busy}>
          {busy ? 'Saving…' : 'Save schedule'}
        </Button>
      </div>
    </Card>
  )
}

/**
 * A schedule per channel. There is no queue behind this: the stored cadence, day
 * and hour plus the clock decide when an issue is due, and publishing is
 * idempotent per target+period, so a missed hour catches up on the next day
 * rather than being lost.
 */
export function SchedulePage() {
  const targets = useAsync(() => api.targets(), [])

  if (targets.loading && !targets.data) return <Spinner />
  if (targets.error) return <Banner kind="error">{targets.error.message}</Banner>

  const usable = (targets.data ?? []).filter((t) => t.enabled)

  return (
    <div className="space-y-4">
      <p className="max-w-prose text-xs text-[var(--color-ink-dim)]">
        Times are in the server's timezone, and the period boundaries follow it too. Avoid hours before 05:00 — the
        library sync runs at 04:00, so an earlier post describes yesterday's library. Deletions are only ever
        announced by an issue that actually goes out, so a channel that never publishes never removes anything.
      </p>

      {usable.length === 0 ? (
        <Card>
          <p className="text-sm text-[var(--color-ink-dim)]">
            No enabled channels yet. Add one under Settings → Channels first.
          </p>
        </Card>
      ) : (
        usable.map((target) => <TargetSchedule key={target.id} target={target} onSaved={targets.reload} />)
      )}
    </div>
  )
}
