import { useState } from 'react'
import { ConnectionsPage } from './Connections.js'
import { ChannelsPage } from './Channels.js'
import { TemplatesPage } from './Templates.js'
import { SchedulePage } from './Schedule.js'
import { AccountPage } from './Account.js'

const SUBS = [
  { id: 'connections', label: 'Connections' },
  { id: 'channels', label: 'Channels' },
  { id: 'templates', label: 'Templates' },
  { id: 'schedule', label: 'Schedule' },
  { id: 'account', label: 'Account' },
] as const

type SubId = (typeof SUBS)[number]['id']

/**
 * Everything you set up once, behind one tab, so the top bar is only the things
 * you actually do: browse, compose, send, curate.
 *
 * Pills rather than the top bar's underline tabs — two stacked underline rows read
 * as one broken control. Deliberately not a shared `TabBar` component: the top bar
 * carries a selection badge and a "planned" list this does not, so sharing would
 * cost a variant prop and a render slot for two callers.
 */
export function SettingsPage() {
  const [sub, setSub] = useState<SubId>('connections')

  return (
    <div className="space-y-4">
      <nav className="flex flex-wrap gap-1">
        {SUBS.map((s) => (
          <button
            key={s.id}
            onClick={() => setSub(s.id)}
            className={`rounded-lg border px-3 py-1.5 text-sm transition-colors ${
              sub === s.id
                ? 'border-[var(--color-accent)] text-[var(--color-ink)]'
                : 'border-[var(--color-line)] text-[var(--color-ink-dim)] hover:text-[var(--color-ink)]'
            }`}
          >
            {s.label}
          </button>
        ))}
      </nav>

      {sub === 'connections' ? <ConnectionsPage /> : null}
      {sub === 'channels' ? <ChannelsPage /> : null}
      {sub === 'templates' ? <TemplatesPage /> : null}
      {sub === 'schedule' ? <SchedulePage /> : null}
      {sub === 'account' ? <AccountPage /> : null}
    </div>
  )
}
