import { useState } from 'react'
import type { ExecutionBlock, RemovalState } from '@newsletarr/shared'
import { ApiError, api, useAsync, type RemovalRow } from '../api.js'
import { Banner, Button, Card, Field, Input, Select, Spinner } from '../components/ui.js'

/**
 * The curation queue — where a suggestion becomes a human decision.
 *
 * The page deliberately never offers a one-click "delete this now". Execution
 * is gated server-side on the item having appeared in a *published* Leaving
 * issue with its notice period elapsed, so the honest thing for the UI to do is
 * show why each item is or is not eligible rather than imply the button decides.
 */

const STATES: RemovalState[] = ['candidate', 'approved', 'announced', 'failed', 'removed', 'spared']

/** Plain-language rendering of the server's machine-readable blocks. */
const BLOCK_TEXT: Record<ExecutionBlock, string> = {
  not_announced: 'not yet published in a Leaving section',
  notice_period_not_met: 'notice period still running',
  remove_after_in_future: 'removal date not reached',
  no_arr_connection: 'no connector can delete this',
  dry_run: 'DELETE_DRY_RUN is on',
  item_missing: 'item is no longer in the library cache',
}

const STATE_STYLE: Record<string, string> = {
  candidate: 'text-[var(--color-ink-dim)]',
  approved: 'text-[#f0dda1]',
  announced: 'text-[#a1c4f0]',
  removed: 'text-[#a1f0b8]',
  failed: 'text-[#f0a1a1]',
  spared: 'text-[var(--color-ink-dim)]',
}

const fmtBytes = (n: number | null) => (n ? `${(n / 1e9).toFixed(1)} GB` : '—')
const fmtDate = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString() : '—')

function QueueRow({
  row,
  blocks,
  onChanged,
}: {
  row: RemovalRow
  blocks: ExecutionBlock[] | null
  onChanged: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [graceDays, setGraceDays] = useState(14)
  const [error, setError] = useState<string | null>(null)

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      onChanged()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="border-b border-[var(--color-line)]/50 py-3 last:border-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{row.title}</span>
            {row.year ? <span className="text-[var(--color-ink-dim)]">({row.year})</span> : null}
            <span className={`text-xs ${STATE_STYLE[row.state] ?? ''}`}>{row.state}</span>
            <span className="text-xs text-[var(--color-ink-dim)]">
              {row.kind} · {fmtBytes(row.sizeBytes)}
            </span>
          </div>
          <p className="mt-1 max-w-prose text-xs text-[var(--color-ink-dim)]">{row.reason}</p>
          {row.removeAfter ? (
            <p className="mt-1 text-xs text-[var(--color-ink-dim)]">
              leaves {fmtDate(row.removeAfter)} · {row.minNoticeDays} days notice
              {row.announcedAt ? ` · announced ${fmtDate(row.announcedAt)}` : ' · not announced yet'}
            </p>
          ) : null}
          {row.executeError ? <p className="mt-1 text-xs text-[#f0a1a1]">{row.executeError}</p> : null}
          {blocks && blocks.length > 0 ? (
            <p className="mt-1 text-xs text-[var(--color-ink-dim)]">
              Blocked: {blocks.map((b) => BLOCK_TEXT[b]).join(' · ')}
            </p>
          ) : null}
          {blocks && blocks.length === 0 ? (
            <p className="mt-1 text-xs text-[#a1f0b8]">Ready to execute on the next run.</p>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {row.state === 'candidate' ? (
            <>
              <input
                type="number"
                min={0}
                max={365}
                value={graceDays}
                onChange={(e) => setGraceDays(+e.target.value)}
                title="Days before the item is eligible for deletion"
                className="w-16 rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-0)] px-2 py-1 text-sm"
              />
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => act(() => api.approveRemoval(row.id, { graceDays }))}
              >
                Approve
              </Button>
            </>
          ) : null}
          {row.state === 'failed' ? (
            <Button disabled={busy} onClick={() => act(() => api.retryRemoval(row.id))}>
              Retry
            </Button>
          ) : null}
          {row.state !== 'removed' && row.state !== 'spared' ? (
            <Button variant="ghost" disabled={busy} onClick={() => act(() => api.spareRemoval(row.id))}>
              Keep
            </Button>
          ) : null}
        </div>
      </div>
      {error ? (
        <div className="mt-2">
          <Banner kind="error">{error}</Banner>
        </div>
      ) : null}
    </div>
  )
}

export function RetentionPage() {
  const [state, setState] = useState<RemovalState | ''>('candidate')
  const [busy, setBusy] = useState<null | 'stats' | 'scan' | 'execute'>(null)
  const [message, setMessage] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string } | null>(null)

  const rules = useAsync(() => api.retentionRules(), [])
  const plan = useAsync(() => api.retentionPlan(), [])
  const queue = useAsync(() => api.removals(state ? { state, limit: 100 } : { limit: 100 }), [state])

  const blocksFor = (removalId: string) =>
    plan.data?.entries.find((e) => e.removalId === removalId)?.blocks ?? null

  const reloadAll = () => {
    queue.reload()
    plan.reload()
  }

  const run = async (which: 'stats' | 'scan' | 'execute') => {
    setBusy(which)
    setMessage(null)
    try {
      if (which === 'stats') {
        const r = await api.syncPlayStats()
        setMessage({
          kind: r.warnings.length ? 'warn' : 'ok',
          text: `Stats synced for ${r.items} items (${r.withPlays} with plays).${r.warnings.length ? ` ${r.warnings.join(' ')}` : ''}`,
        })
      } else if (which === 'scan') {
        const r = await api.scanRetention()
        setMessage({
          kind: r.warnings.length ? 'warn' : 'ok',
          text: `Evaluated ${r.evaluated} items against ${r.rulesRun} rule(s): ${r.created} new candidate(s), ${r.protectedCount} protected.${r.warnings.length ? ` ${r.warnings.join(' ')}` : ''}`,
        })
      } else {
        const r = await api.executeRemovals()
        setMessage({
          kind: r.dryRun ? 'warn' : 'ok',
          text: r.dryRun
            ? `Dry run — nothing was deleted. ${r.entries.filter((e) => e.blocks.every((b) => b === 'dry_run')).length} item(s) would have been. Set DELETE_DRY_RUN=false to arm execution.`
            : `Executed ${r.executed}, failed ${r.failed}, skipped ${r.skipped}. Freed ${fmtBytes(r.freedBytes)}.`,
        })
      }
      reloadAll()
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : String(err) })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-4">
      {plan.data?.dryRun ? (
        <Banner kind="warn">
          <strong>DELETE_DRY_RUN is on.</strong> Candidates are found, approved and announced normally, but nothing is
          ever deleted. Set <code>DELETE_DRY_RUN=false</code> in <code>.env</code> to arm execution.
        </Banner>
      ) : (
        <Banner kind="error">
          <strong>Deletion is armed.</strong> Approved items that have been announced in a published newsletter will be
          permanently deleted once their notice period elapses.
        </Banner>
      )}

      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <Button variant="primary" disabled={busy !== null} onClick={() => run('stats')}>
            {busy === 'stats' ? <Spinner /> : 'Sync playback stats'}
          </Button>
          <Button disabled={busy !== null} onClick={() => run('scan')}>
            {busy === 'scan' ? <Spinner /> : 'Scan for candidates'}
          </Button>
          <Button disabled={busy !== null} onClick={() => run('execute')}>
            {busy === 'execute' ? <Spinner /> : 'Run executor'}
          </Button>
          <div className="ml-auto w-40">
            <Field label="Show">
              <Select value={state} onChange={(e) => setState(e.target.value as RemovalState | '')}>
                <option value="">All</option>
                {STATES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </div>
        <p className="mt-3 text-xs text-[var(--color-ink-dim)]">
          Stats first, then scan — rules refuse to run until playback history has been pulled at least once, because on
          a never-synced database every title looks unwatched.
        </p>
        {message ? (
          <div className="mt-3">
            <Banner kind={message.kind}>{message.text}</Banner>
          </div>
        ) : null}
      </Card>

      {rules.data && rules.data.length > 0 ? (
        <Card>
          <h3 className="mb-2 font-semibold">Rules</h3>
          <div className="space-y-1 text-sm">
            {rules.data.map((rule) => (
              <div key={rule.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {rule.name}
                  <span className="ml-2 text-xs text-[var(--color-ink-dim)]">
                    {rule.action} · grace {rule.graceDays}d · notice {rule.minNoticeDays}d
                  </span>
                </span>
                <span className={`text-xs ${rule.enabled ? 'text-[#a1f0b8]' : 'text-[var(--color-ink-dim)]'}`}>
                  {rule.enabled ? 'enabled' : 'disabled'}
                </span>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {queue.error ? <Banner kind="error">{queue.error.message}</Banner> : null}
      {queue.loading && !queue.data ? <Spinner /> : null}

      {queue.data ? (
        <Card>
          <h3 className="mb-1 font-semibold">Queue</h3>
          {queue.data.items.length === 0 ? (
            <p className="py-4 text-sm text-[var(--color-ink-dim)]">
              Nothing here. Sync stats and run a scan — or every candidate has already been decided.
            </p>
          ) : (
            queue.data.items.map((row) => (
              <QueueRow key={row.id} row={row} blocks={blocksFor(row.id)} onChanged={reloadAll} />
            ))
          )}
        </Card>
      ) : null}

      <p className="text-xs text-[var(--color-ink-dim)]">
        An approved item only becomes deletable after it has appeared in a <strong>published</strong> Leaving section
        and its notice period has elapsed. Publish a newsletter that includes Leaving to start that clock.
      </p>
    </div>
  )
}
