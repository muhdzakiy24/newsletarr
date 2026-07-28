import { useEffect, useState } from 'react'
import {
  SECTION_META,
  TEMPLATE_TOKENS,
  type SectionKind,
  type Template,
  type TemplateConfig,
} from '@newsletarr/shared'
import { ApiError, api, useAsync } from '../api.js'
import { Banner, Button, Card, Field, Input, Select, Textarea } from '../components/ui.js'

const SECTIONS: SectionKind[] = ['new', 'leaving', 'upcoming']

const hex = (color: number) => `#${color.toString(16).padStart(6, '0')}`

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
          : { kind: 'ok', text: 'Saved. Preview an issue on the Newsletters tab to see it.' },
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

/**
 * One template per section, edited here rather than beside the preview: the server
 * re-reads templates on every render, so a save shows up on the next Preview with
 * nothing to wire up.
 *
 * `max-w-xl` because this form was laid out for the Newsletters page's 380px
 * column — its paired number inputs look absurd stretched across the full width.
 */
export function TemplatesPage() {
  const templates = useAsync(() => api.templates(), [])
  const [editing, setEditing] = useState<SectionKind>('new')
  const editable = templates.data?.find((t) => t.section === editing)

  return (
    <div className="max-w-xl space-y-4">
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
  )
}
