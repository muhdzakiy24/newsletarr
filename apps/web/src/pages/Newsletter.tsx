import { useEffect, useState } from 'react'
import {
  SECTION_META,
  TEMPLATE_TOKENS,
  type Cadence,
  type DiscordEmbed,
  type RenderedIssue,
  type SectionKind,
  type Template,
  type TemplateConfig,
} from '@newsletarr/shared'
import { ApiError, api, useAsync } from '../api.js'
import { Banner, Button, Card, Field, Input, Select, Spinner, Textarea } from '../components/ui.js'

const SECTIONS: SectionKind[] = ['new', 'leaving', 'upcoming']

const todayIso = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Local noon, so a timezone offset can never push the anchor into the previous day. */
const anchorOf = (isoDay: string) => Date.parse(`${isoDay}T12:00:00`)

const hex = (color: number) => `#${color.toString(16).padStart(6, '0')}`

/** Discord renders `**bold**`; that is the only markup our default templates emit. */
function Markup({ text }: { text: string }) {
  return <>{text.split('**').map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part))}</>
}

/**
 * Approximate Discord chrome around a real embed. The embed JSON and the collage
 * are the server's actual output — only the surrounding client is a stand-in.
 */
function EmbedPreview({ embed, attachments }: { embed: DiscordEmbed; attachments: RenderedIssue['messages'][number]['attachments'] }) {
  const file = embed.image?.url?.startsWith('attachment://') ? embed.image.url.slice('attachment://'.length) : null
  const attachment = file ? attachments.find((a) => a.filename === file) : null

  return (
    <div
      className="rounded border-l-4 bg-[#2b2d31] p-4"
      style={{ borderColor: hex(embed.color ?? 0x5865f2) }}
    >
      {embed.title ? <div className="mb-1 font-semibold text-white">{embed.title}</div> : null}
      {embed.description ? (
        <div className="mb-3 text-sm whitespace-pre-wrap text-[#dbdee1]">
          <Markup text={embed.description} />
        </div>
      ) : null}
      {attachment ? (
        <img src={attachment.url} alt="Section collage" className="w-full max-w-[520px] rounded" />
      ) : null}
      {embed.footer ? <div className="mt-2 text-xs text-[#949ba4]">{embed.footer.text}</div> : null}
    </div>
  )
}

function TemplateEditor({ template, onSaved }: { template: Template; onSaved: () => void }) {
  const [config, setConfig] = useState<TemplateConfig>(template.config)
  const [enabled, setEnabled] = useState(template.enabled)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error' | 'warn'; text: string } | null>(null)

  // The parent swaps templates when the section tab changes; re-seed the draft.
  useEffect(() => {
    setConfig(template.config)
    setEnabled(template.enabled)
    setMessage(null)
  }, [template])

  const set = <K extends keyof TemplateConfig>(key: K, value: TemplateConfig[K]) =>
    setConfig((prev) => ({ ...prev, [key]: value }))

  const save = async () => {
    setBusy(true)
    setMessage(null)
    try {
      const res = await api.saveTemplate(template.id, { config, enabled })
      setMessage(
        res.warnings.length
          ? { kind: 'warn', text: res.warnings.join(' · ') }
          : { kind: 'ok', text: 'Saved. Re-render the preview to see it.' },
      )
      onSaved()
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}

      <Field label="Title" hint={`Header tokens: ${TEMPLATE_TOKENS.header.map((t) => `{{${t}}}`).join(' ')}`}>
        <Input value={config.titleTemplate} onChange={(e) => set('titleTemplate', e.target.value)} />
      </Field>
      <Field label="Intro">
        <Textarea rows={2} value={config.introTemplate} onChange={(e) => set('introTemplate', e.target.value)} />
      </Field>
      <Field label="Item" hint={`Item tokens: ${TEMPLATE_TOKENS.item.map((t) => `{{${t}}}`).join(' ')}`}>
        <Textarea rows={2} value={config.itemTemplate} onChange={(e) => set('itemTemplate', e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Joiner">
          <Input value={config.itemJoiner} onChange={(e) => set('itemJoiner', e.target.value)} />
        </Field>
        <Field label="Max items">
          <Input
            type="number"
            min={1}
            max={100}
            value={config.maxItems}
            onChange={(e) => set('maxItems', +e.target.value)}
          />
        </Field>
      </div>
      <Field label="Overflow line" hint="Shown when there are more items than the maximum.">
        <Input value={config.overflowTemplate} onChange={(e) => set('overflowTemplate', e.target.value)} />
      </Field>
      <Field label="Footer">
        <Input value={config.footerTemplate} onChange={(e) => set('footerTemplate', e.target.value)} />
      </Field>

      <div className="grid grid-cols-3 gap-3">
        <Field label="Colour">
          <input
            type="color"
            value={hex(config.color)}
            onChange={(e) => set('color', parseInt(e.target.value.slice(1), 16))}
            className="h-9 w-full rounded-lg border border-[var(--color-line)] bg-[var(--color-surface-0)]"
          />
        </Field>
        <Field label="Collage cols">
          <Input
            type="number"
            min={1}
            max={8}
            value={config.collage.columns}
            onChange={(e) => set('collage', { ...config.collage, columns: +e.target.value })}
          />
        </Field>
        <Field label="Collage rows">
          <Input
            type="number"
            min={1}
            max={6}
            value={config.collage.rows}
            onChange={(e) => set('collage', { ...config.collage, rows: +e.target.value })}
          />
        </Field>
      </div>

      <Field label="Poster badge">
        <Select
          value={config.collage.badge}
          onChange={(e) => set('collage', { ...config.collage, badge: e.target.value as TemplateConfig['collage']['badge'] })}
        >
          <option value="none">None</option>
          <option value="leavingDate">Leaving date</option>
          <option value="rating">Rating</option>
          <option value="year">Year</option>
        </Select>
      </Field>

      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Enabled
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={config.includeCollage}
            onChange={(e) => set('includeCollage', e.target.checked)}
          />
          Collage
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={config.groupSeasons}
            onChange={(e) => set('groupSeasons', e.target.checked)}
          />
          Group seasons
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={config.hideWhenEmpty}
            onChange={(e) => set('hideWhenEmpty', e.target.checked)}
          />
          Hide when empty
        </label>
      </div>

      <Button variant="primary" onClick={save} disabled={busy}>
        {busy ? 'Saving…' : 'Save template'}
      </Button>
    </div>
  )
}

export function NewsletterPage() {
  const templates = useAsync(() => api.templates(), [])
  const targets = useAsync(() => api.targets(), [])
  const issues = useAsync(() => api.issues(), [])

  const [cadence, setCadence] = useState<Cadence>('monthly')
  const [anchorDay, setAnchorDay] = useState(todayIso())
  const [chosen, setChosen] = useState<SectionKind[]>([...SECTIONS])
  const [targetId, setTargetId] = useState('')
  const [editing, setEditing] = useState<SectionKind>('new')

  const [preview, setPreview] = useState<RenderedIssue | null>(null)
  const [busy, setBusy] = useState<'preview' | 'send' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  /** Set when a send hit 409 — the issue exists, so the only way forward is an edit. */
  const [conflict, setConflict] = useState(false)

  const request = { cadence, anchor: anchorOf(anchorDay), sections: chosen }
  const editable = templates.data?.find((t) => t.section === editing)

  /** Rebuilt from SECTIONS so the order stays canonical however they are ticked. */
  const toggleSection = (section: SectionKind) =>
    setChosen((prev) => SECTIONS.filter((s) => (s === section ? !prev.includes(s) : prev.includes(s))))

  const runPreview = async () => {
    setBusy('preview')
    setError(null)
    setConflict(false)
    try {
      setPreview(await api.previewIssue(request))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const send = async (mode: 'create' | 'update') => {
    const target = targets.data?.find((t) => t.id === targetId)
    if (!target) return
    if (
      !window.confirm(
        `${mode === 'update' ? 'Edit the existing post' : 'Post this newsletter'} in ${target.label}?\n\nThis is live — real message, real channel.`,
      )
    ) {
      return
    }
    setBusy('send')
    setError(null)
    try {
      const res = await api.sendIssue({ ...request, targetId, mode })
      setSent(
        `${res.updated ? 'Updated' : 'Published'} ${res.periodLabel} — ${res.messageIds.length} message(s).${
          res.warnings.length ? ` ${res.warnings.join(' ')}` : ''
        }`,
      )
      setConflict(false)
      issues.reload()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err))
      setConflict(err instanceof ApiError && err.status === 409)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[380px_1fr]">
      <div className="space-y-4">
        <Card>
          <h3 className="mb-3 font-semibold">Issue</h3>
          <div className="space-y-3">
            <Field label="Cadence" hint="Boundaries are evaluated in the server's timezone.">
              <Select value={cadence} onChange={(e) => setCadence(e.target.value as Cadence)}>
                <option value="monthly">Monthly</option>
                <option value="weekly">Weekly (Mon–Sun)</option>
              </Select>
            </Field>
            <Field label="Any day inside the period">
              <Input type="date" value={anchorDay} onChange={(e) => setAnchorDay(e.target.value)} />
            </Field>
            <Field label="Sections">
              <div className="flex flex-wrap gap-3 pt-1 text-sm">
                {SECTIONS.map((section) => (
                  <label key={section} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={chosen.includes(section)}
                      onChange={() => toggleSection(section)}
                    />
                    {SECTION_META[section].defaultEmoji} {SECTION_META[section].label}
                  </label>
                ))}
              </div>
            </Field>
            <Field label="Post to">
              <Select value={targetId} onChange={(e) => setTargetId(e.target.value)}>
                <option value="">Select a channel…</option>
                {(targets.data ?? [])
                  .filter((t) => t.enabled)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
              </Select>
            </Field>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button variant="primary" onClick={runPreview} disabled={busy !== null || chosen.length === 0}>
              {busy === 'preview' ? <Spinner /> : 'Preview'}
            </Button>
            <Button onClick={() => send('create')} disabled={busy !== null || !targetId || !preview}>
              {busy === 'send' ? <Spinner /> : 'Send'}
            </Button>
            {conflict ? (
              <Button variant="danger" onClick={() => send('update')} disabled={busy !== null}>
                Edit existing post
              </Button>
            ) : null}
          </div>
          {!preview ? (
            <p className="mt-3 text-xs text-[var(--color-ink-dim)]">Preview first — Send posts exactly what you see.</p>
          ) : null}
        </Card>

        <Card>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Template</h3>
            <div className="flex gap-1">
              {SECTIONS.map((section) => (
                <button
                  key={section}
                  onClick={() => setEditing(section)}
                  className={`rounded-lg border px-2 py-1 text-xs ${
                    editing === section
                      ? 'border-[var(--color-accent)] text-[var(--color-ink)]'
                      : 'border-[var(--color-line)] text-[var(--color-ink-dim)]'
                  }`}
                >
                  {SECTION_META[section].label}
                </button>
              ))}
            </div>
          </div>
          {editable ? (
            <TemplateEditor template={editable} onSaved={templates.reload} />
          ) : (
            <p className="text-sm text-[var(--color-ink-dim)]">
              {templates.loading ? 'Loading…' : 'No template seeded for this section.'}
            </p>
          )}
        </Card>
      </div>

      <div className="space-y-4">
        {error ? <Banner kind="error">{error}</Banner> : null}
        {sent ? <Banner kind="ok">{sent}</Banner> : null}
        {preview?.warnings.map((w) => (
          <Banner key={w} kind="warn">
            {w}
          </Banner>
        ))}

        {preview ? (
          <>
            <Card className="!p-4">
              <p className="mb-3 text-xs text-[var(--color-ink-dim)]">
                {preview.period.label} · {preview.messages.length} message(s) ·{' '}
                {preview.sections
                  .map((s) => `${SECTION_META[s.section].label} ${s.included ? s.count : 'skipped'}`)
                  .join(' · ')}
              </p>
              <div className="space-y-3">
                {preview.messages.flatMap((message, mi) =>
                  message.embeds.map((embed, ei) => (
                    <EmbedPreview key={`${mi}-${ei}`} embed={embed} attachments={message.attachments} />
                  )),
                )}
              </div>
              {preview.messages.length === 0 ? (
                <p className="text-sm text-[var(--color-ink-dim)]">
                  Nothing to post for {preview.period.label}. Sections with no items are hidden by their template.
                </p>
              ) : null}
            </Card>
            <p className="text-xs text-[var(--color-ink-dim)]">
              Character budget:{' '}
              {preview.messages.map((m, i) => `#${i + 1} ${m.charCount}/6000`).join(' · ') || 'n/a'}
            </p>
          </>
        ) : (
          <Card>
            <p className="text-sm text-[var(--color-ink-dim)]">
              Pick a period and hit Preview. The embeds and collages rendered here are the ones that get uploaded —
              publishing runs the same code, it just adds the HTTP call.
            </p>
          </Card>
        )}

        {issues.data && issues.data.length > 0 ? (
          <Card>
            <h3 className="mb-3 font-semibold">History</h3>
            <div className="space-y-2 text-sm">
              {issues.data.map((issue) => (
                <div key={issue.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-line)] pb-2 last:border-0">
                  <span>
                    <span className="font-mono text-xs">{issue.period}</span> → {issue.targetLabel}
                    <span className="ml-2 text-xs text-[var(--color-ink-dim)]">
                      {issue.sections.map((s) => `${SECTION_META[s.section].label} ${s.count}`).join(' · ')}
                    </span>
                  </span>
                  <span
                    className={`text-xs ${issue.state === 'published' ? 'text-[#a1f0b8]' : issue.state === 'failed' ? 'text-[#f0a1a1]' : 'text-[var(--color-ink-dim)]'}`}
                  >
                    {issue.state}
                    {issue.publishedAt ? ` · ${new Date(issue.publishedAt).toLocaleString()}` : ''}
                  </span>
                </div>
              ))}
            </div>
          </Card>
        ) : null}
      </div>
    </div>
  )
}
