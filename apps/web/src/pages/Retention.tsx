import { useState } from 'react'
import {
  MediaKind,
  RetentionFilter,
  RetentionRuleInput,
  protectLibraryFilter,
  type ExecutionBlock,
  type RemovalState,
  type RetentionRule,
} from '@newsletarr/shared'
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

/** Empty input means "do not apply this criterion", which the schema spells `null`. */
const numOrNull = (v: string) => (v.trim() === '' ? null : Number(v))

/**
 * A checkbox with its label beside it — `Field` puts labels above their control,
 * which reads wrong for a tickbox. Local until a second page needs one.
 */
function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-[var(--color-accent)]"
      />
      {label}
    </label>
  )
}

const blankRule = (): RetentionRuleInput => ({
  name: '',
  enabled: true,
  priority: 100,
  action: 'suggest',
  graceDays: 14,
  minNoticeDays: 7,
  // The schema seeds `excludeCollections: ['Keep Forever']`, which would make the
  // scan skip this rule entirely — collection membership is not synced yet.
  filter: RetentionFilter.parse({ excludeCollections: [] }),
})

/**
 * The whole rule, editable. Every field here already existed in the API and the
 * filter semantics are pinned by `retention.test.ts` — this is the form that was
 * missing, not new behaviour.
 */
function RuleEditor({
  rule,
  libraries,
  onDone,
}: {
  rule: RetentionRule | RetentionRuleInput
  libraries: Array<{ libraryId: string; libraryName: string; count: number }>
  onDone: () => void
}) {
  const existingId = 'id' in rule ? rule.id : null
  const [draft, setDraft] = useState<RetentionRuleInput>(rule)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const set = <K extends keyof RetentionRuleInput>(key: K, value: RetentionRuleInput[K]) =>
    setDraft((prev) => ({ ...prev, [key]: value }))
  const setFilter = <K extends keyof RetentionRuleInput['filter']>(key: K, value: RetentionRuleInput['filter'][K]) =>
    setDraft((prev) => ({ ...prev, filter: { ...prev.filter, [key]: value } }))

  const toggleIn = <T,>(list: T[], value: T, on: boolean) =>
    on ? [...list, value] : list.filter((x) => x !== value)

  const save = async () => {
    const parsed = RetentionRuleInput.safeParse(draft)
    if (!parsed.success) {
      setError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(' · '))
      return
    }
    // Cross-field, so the schema cannot express it: the server rejects an approval
    // whose grace period is shorter than the notice period, and that rejection
    // would land later, on someone else's click.
    if (parsed.data.graceDays < parsed.data.minNoticeDays) {
      setError('Grace period must be at least the notice period, or approvals will be rejected.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      if (existingId) await api.saveRetentionRule(existingId, parsed.data)
      else await api.createRetentionRule(parsed.data)
      onDone()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const gb = draft.filter.minSizeBytes === null ? '' : String(draft.filter.minSizeBytes / 1e9)

  return (
    <div className="space-y-4 rounded-lg border border-[var(--color-accent)]/40 bg-[var(--color-surface-2)] p-4">
      {error ? <Banner kind="error">{error}</Banner> : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name">
          <Input value={draft.name} onChange={(e) => set('name', e.target.value)} placeholder="Stale movies" />
        </Field>
        <Field label="Action" hint="Protect rules shield items; they never propose a removal.">
          <Select value={draft.action} onChange={(e) => set('action', e.target.value as RetentionRuleInput['action'])}>
            <option value="suggest">Suggest removals</option>
            <option value="protect">Protect from removal</option>
          </Select>
        </Field>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Priority" hint="Lower runs first.">
          <Input type="number" value={draft.priority} onChange={(e) => set('priority', +e.target.value)} />
        </Field>
        <Field label="Grace days" hint="Default gap between approval and removal.">
          <Input
            type="number"
            min={0}
            max={365}
            value={draft.graceDays}
            onChange={(e) => set('graceDays', +e.target.value)}
          />
        </Field>
        <Field label="Notice days" hint="Minimum warning in a published issue.">
          <Input
            type="number"
            min={0}
            max={90}
            value={draft.minNoticeDays}
            onChange={(e) => set('minNoticeDays', +e.target.value)}
          />
        </Field>
      </div>

      <Field label="Applies to" hint="A series and its seasons are separate kinds.">
        <div className="flex flex-wrap gap-4 pt-1">
          {MediaKind.options.map((kind) => (
            <Check
              key={kind}
              label={kind}
              checked={draft.filter.kinds.includes(kind)}
              onChange={(on) => setFilter('kinds', toggleIn(draft.filter.kinds, kind, on))}
            />
          ))}
        </div>
      </Field>

      <Field
        label="Libraries"
        hint="Nothing ticked = every library. Empty libraries do not appear here until they hold something."
      >
        <div className="flex flex-wrap gap-4 pt-1">
          {libraries.length === 0 ? (
            <span className="text-xs text-[var(--color-ink-dim)]">Sync the library first.</span>
          ) : (
            libraries.map((lib) => (
              <Check
                key={lib.libraryId}
                label={`${lib.libraryName} (${lib.count})`}
                checked={draft.filter.libraryIds.includes(lib.libraryId)}
                onChange={(on) => setFilter('libraryIds', toggleIn(draft.filter.libraryIds, lib.libraryId, on))}
              />
            ))
          )}
        </div>
      </Field>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="In the library for at least (days)" hint="Blank = any age. A missing added-date never matches.">
          <Input
            type="number"
            min={0}
            value={draft.filter.addedBeforeDays ?? ''}
            onChange={(e) => setFilter('addedBeforeDays', numOrNull(e.target.value))}
          />
        </Field>
        <Field label="Counts as stale after (days without a play)" hint="Blank = ignore play recency.">
          <Input
            type="number"
            min={0}
            value={draft.filter.noPlaysInDays ?? ''}
            onChange={(e) => setFilter('noPlaysInDays', numOrNull(e.target.value))}
          />
        </Field>
        <Field label="At most this many plays ever" hint="Blank = no ceiling.">
          <Input
            type="number"
            min={0}
            value={draft.filter.maxPlaysTotal ?? ''}
            onChange={(e) => setFilter('maxPlaysTotal', numOrNull(e.target.value))}
          />
        </Field>
        <Field label="Rating no higher than" hint="0–10. Unrated titles never match.">
          <Input
            type="number"
            min={0}
            max={10}
            step={0.1}
            value={draft.filter.maxCommunityRating ?? ''}
            onChange={(e) => setFilter('maxCommunityRating', numOrNull(e.target.value))}
          />
        </Field>
        <Field label="At least this big (GB)" hint="Blank = any size. Unknown sizes never match.">
          <Input
            type="number"
            min={0}
            step={0.5}
            value={gb}
            onChange={(e) => {
              const v = numOrNull(e.target.value)
              setFilter('minSizeBytes', v === null ? null : Math.round(v * 1e9))
            }}
          />
        </Field>
        <Field label="Skip these genres" hint="Comma separated, matched case-insensitively.">
          <Input
            value={draft.filter.excludeGenres.join(', ')}
            onChange={(e) =>
              setFilter(
                'excludeGenres',
                e.target.value
                  .split(',')
                  .map((g) => g.trim())
                  .filter(Boolean),
              )
            }
          />
        </Field>
      </div>

      <div className="flex flex-wrap gap-4">
        <Check
          label="Never touch favourites"
          checked={draft.filter.excludeFavorites}
          onChange={(v) => setFilter('excludeFavorites', v)}
        />
        <Check label="Rule is enabled" checked={draft.enabled} onChange={(v) => set('enabled', v)} />
      </div>

      {draft.filter.excludeCollections.length > 0 ? (
        <Banner kind="warn">
          This rule excludes the collection(s) {draft.filter.excludeCollections.join(', ')}, and collection membership
          is not synced yet — so the scan skips this rule entirely and it does nothing at all.{' '}
          <button className="underline" onClick={() => setFilter('excludeCollections', [])}>
            Clear it
          </button>
          .
        </Banner>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={save} disabled={busy}>
          {busy ? 'Saving…' : existingId ? 'Save rule' : 'Create rule'}
        </Button>
        <Button variant="ghost" onClick={onDone} disabled={busy}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

function QueueRow({
  row,
  blocks,
  rules,
  onChanged,
}: {
  row: RemovalRow
  blocks: ExecutionBlock[] | null
  rules: RetentionRule[]
  onChanged: () => void
}) {
  const [busy, setBusy] = useState(false)
  // The rule's own grace period, which is what it is for. ponytail: follows the
  // rule as it stands now, not as it stood at scan time — point-in-time fidelity
  // would mean copying grace_days onto the removal row like min_notice_days.
  const [graceDays, setGraceDays] = useState(rules.find((r) => r.id === row.ruleId)?.graceDays ?? 14)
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
  const libraries = useAsync(() => api.libraries(), [])
  /** The rule being edited: an existing one, a blank one, or nothing open. */
  const [editing, setEditing] = useState<RetentionRule | RetentionRuleInput | null>(null)
  const plan = useAsync(() => api.retentionPlan(), [])
  const queue = useAsync(() => api.removals(state ? { state, limit: 100 } : { limit: 100 }), [state])

  /** Rows with no library id cannot be named in a filter, so they are not offerable. */
  const pickableLibraries = (libraries.data ?? [])
    .filter((l): l is { libraryId: string; libraryName: string | null; count: number } => l.libraryId !== null)
    .map((l) => ({ ...l, libraryName: l.libraryName ?? l.libraryId }))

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

      <Card>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">Rules</h3>
          {editing === null ? (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setEditing(blankRule())}>New rule</Button>
              <Select
                value=""
                onChange={(e) => {
                  const lib = pickableLibraries.find((l) => l.libraryId === e.target.value)
                  if (!lib) return
                  setEditing({
                    ...blankRule(),
                    name: `Never touch ${lib.libraryName}`,
                    action: 'protect',
                    priority: 10,
                    filter: protectLibraryFilter(lib.libraryId),
                  })
                }}
              >
                <option value="">Protect a library…</option>
                {pickableLibraries.map((lib) => (
                  <option key={lib.libraryId} value={lib.libraryId}>
                    {lib.libraryName}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
        </div>

        {editing !== null ? (
          <RuleEditor
            rule={editing}
            libraries={pickableLibraries}
            onDone={() => {
              setEditing(null)
              rules.reload()
            }}
          />
        ) : (
          <div className="space-y-1 text-sm">
            {(rules.data ?? []).length === 0 ? (
              <p className="py-2 text-xs text-[var(--color-ink-dim)]">
                No rules yet. Nothing will ever be proposed for removal until one exists.
              </p>
            ) : null}
            {(rules.data ?? []).map((rule) => (
              <div
                key={rule.id}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-line)]/50 py-2 last:border-0"
              >
                <span className="min-w-0">
                  {rule.name}
                  <span className="ml-2 text-xs text-[var(--color-ink-dim)]">
                    {rule.action} · {rule.filter.kinds.join('/')} ·{' '}
                    {rule.filter.noPlaysInDays === null ? 'any play age' : `stale after ${rule.filter.noPlaysInDays}d`} ·
                    grace {rule.graceDays}d · notice {rule.minNoticeDays}d
                  </span>
                  {rule.filter.excludeCollections.length > 0 ? (
                    <span className="ml-2 text-xs text-[#f0dda1]">skipped at scan — collections not synced</span>
                  ) : null}
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className={`text-xs ${rule.enabled ? 'text-[#a1f0b8]' : 'text-[var(--color-ink-dim)]'}`}>
                    {rule.enabled ? 'enabled' : 'disabled'}
                  </span>
                  <Button onClick={() => setEditing(rule)}>Edit</Button>
                  <Button
                    variant="danger"
                    onClick={async () => {
                      if (!window.confirm(`Delete the rule "${rule.name}"? Candidates it already produced stay.`)) return
                      await api.deleteRetentionRule(rule.id)
                      rules.reload()
                    }}
                  >
                    Delete
                  </Button>
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>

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
              <QueueRow
                key={row.id}
                row={row}
                blocks={blocksFor(row.id)}
                rules={rules.data ?? []}
                onChanged={reloadAll}
              />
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
