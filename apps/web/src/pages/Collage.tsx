import { useState } from 'react'
import { api } from '../api.js'
import { Banner, Button, Card, Field, Input, Spinner } from '../components/ui.js'

interface RenderResult {
  url: string
  width: number
  height: number
  sizeBytes: number
  hash: string
  overflowCount: number
  missingPosters: string[]
  warnings: string[]
}

/**
 * Proves the render path end to end. The image shown here is fetched from the
 * server, not composed in the browser — it is the same file the publish step
 * uploads, which is what keeps preview and delivery honest.
 */
export function CollagePage({ selection, onClear }: { selection: string[]; onClear: () => void }) {
  const [columns, setColumns] = useState(5)
  const [rows, setRows] = useState(2)
  const [posterWidth, setPosterWidth] = useState(300)
  const [gutter, setGutter] = useState(12)
  const [cornerRadius, setCornerRadius] = useState(8)
  const [background, setBackground] = useState('#0b0b0f')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<RenderResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function render() {
    setBusy(true)
    setError(null)
    try {
      setResult(
        await api.renderCollage({
          itemIds: selection,
          layout: { columns, rows, posterWidth, gutter, cornerRadius, background },
        }),
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
      <Card>
        <h3 className="mb-3 font-semibold">Layout</h3>
        <div className="space-y-3">
          <Field label="Columns">
            <Input type="number" min={1} max={8} value={columns} onChange={(e) => setColumns(+e.target.value)} />
          </Field>
          <Field label="Rows">
            <Input type="number" min={1} max={6} value={rows} onChange={(e) => setRows(+e.target.value)} />
          </Field>
          <Field label="Poster width (px)" hint="Height is derived at 2:3">
            <Input
              type="number"
              min={80}
              max={600}
              step={20}
              value={posterWidth}
              onChange={(e) => setPosterWidth(+e.target.value)}
            />
          </Field>
          <Field label="Gutter">
            <Input type="number" min={0} max={64} value={gutter} onChange={(e) => setGutter(+e.target.value)} />
          </Field>
          <Field label="Corner radius">
            <Input
              type="number"
              min={0}
              max={48}
              value={cornerRadius}
              onChange={(e) => setCornerRadius(+e.target.value)}
            />
          </Field>
          <Field label="Background">
            <Input value={background} onChange={(e) => setBackground(e.target.value)} />
          </Field>
        </div>
        <div className="mt-4 flex items-center gap-2">
          <Button variant="primary" onClick={render} disabled={busy || selection.length === 0}>
            {busy ? <Spinner /> : 'Render'}
          </Button>
          <Button onClick={onClear} disabled={selection.length === 0}>
            Clear
          </Button>
        </div>
        <p className="mt-3 text-xs text-[var(--color-ink-dim)]">
          {selection.length} item{selection.length === 1 ? '' : 's'} selected in the Library tab. Capacity is{' '}
          {columns * rows}; extras become a “+N more” tile.
        </p>
      </Card>

      <div className="space-y-4">
        {error ? <Banner kind="error">{error}</Banner> : null}
        {selection.length === 0 ? (
          <Card>
            <p className="text-sm text-[var(--color-ink-dim)]">
              Tick some titles in the Library tab, then render. This is the same collage pipeline the newsletter
              uses — one image per section instead of one embed per title.
            </p>
          </Card>
        ) : null}

        {result ? (
          <>
            {/* Rough Discord embed chrome, so proportions read realistically. */}
            <Card className="!p-4">
              <div className="rounded border-l-4 border-[#2ecc71] bg-[#2b2d31] p-4">
                <div className="mb-1 font-semibold text-white">🆕 New in July 2026</div>
                <div className="mb-3 text-sm text-[#dbdee1]">
                  <strong>Dune: Part Two</strong> · <strong>Shōgun</strong> S01 · <strong>Fallout</strong> S01
                </div>
                <img
                  src={result.url}
                  alt="Rendered collage"
                  className="w-full max-w-[520px] rounded"
                  style={{ aspectRatio: `${result.width} / ${result.height}` }}
                />
              </div>
            </Card>

            <Card>
              <h3 className="mb-2 font-semibold">Render details</h3>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4">
                <div>
                  <dt className="text-xs text-[var(--color-ink-dim)]">Dimensions</dt>
                  <dd>
                    {result.width}×{result.height}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--color-ink-dim)]">Size</dt>
                  <dd>{(result.sizeBytes / 1024).toFixed(0)} KB</dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--color-ink-dim)]">Overflow</dt>
                  <dd>{result.overflowCount}</dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--color-ink-dim)]">Hash</dt>
                  <dd className="font-mono text-xs">{result.hash.slice(0, 12)}</dd>
                </div>
              </dl>
              {result.missingPosters.length ? (
                <div className="mt-3">
                  <Banner kind="warn">
                    No artwork found for: {result.missingPosters.join(', ')} — drawn as titled placeholders.
                  </Banner>
                </div>
              ) : null}
              {result.warnings.map((w) => (
                <div key={w} className="mt-3">
                  <Banner kind="warn">{w}</Banner>
                </div>
              ))}
            </Card>
          </>
        ) : null}
      </div>
    </div>
  )
}
