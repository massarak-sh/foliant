import { useMemo, useState } from 'react'
import type { BinderFile, BinderItem, ExportFormat, ExportPrefs, ExportResult, Manifest } from '../../../shared/types'
import { DEFAULT_EXPORT_PREFS } from '../../../shared/types'
import { walk } from '../../../shared/binder'
import { api } from '../api'
import { cleanError } from '../App'
import { Icon } from './Icon'

interface Props {
  path: string
  manifest: Manifest
  binder: BinderFile
  counts: Record<string, { words: number }>
  /** Opened from the binder's "Export…": start with this item (and everything inside it) chosen. */
  startWith?: string | null
  /** Saves everything typed so far before exporting. */
  flush: () => Promise<void>
  onSavePrefs: (prefs: ExportPrefs) => Promise<void>
  onClose: () => void
}

const FORMATS: { id: ExportFormat; title: string; ext: string; hint: string }[] = [
  { id: 'docx', title: 'Word', ext: '.docx', hint: 'For editors, agents and Word' },
  { id: 'pdf', title: 'PDF', ext: '.pdf', hint: 'Exactly your pages, ready to print' },
  { id: 'epub', title: 'EPUB', ext: '.epub', hint: 'E-readers, Apple Books, Kindle' },
  { id: 'fb2', title: 'FB2', ext: '.fb2', hint: 'PocketBook, FBReader, LitRes' }
]

const pref = (k: string): string => {
  try {
    return localStorage.getItem(k) ?? ''
  } catch {
    return ''
  }
}

function idsInside(it: BinderItem): string[] {
  return [...walk([it])].map((x) => x.id)
}

export function ExportDialog({ path, manifest, binder, counts, startWith, flush, onSavePrefs, onClose }: Props): React.JSX.Element {
  const [prefs, setPrefs] = useState<ExportPrefs>({ ...DEFAULT_EXPORT_PREFS, author: manifest.author ?? '', ...manifest.export })
  const set = (patch: Partial<ExportPrefs>): void => setPrefs((p) => ({ ...p, ...patch }))
  const everything = useMemo(() => [...walk(binder.manuscript)].filter((i) => i.includeInExport !== false).map((i) => i.id), [binder])
  const [scope, setScope] = useState<'all' | 'some'>(startWith ? 'some' : 'all')
  const [chosen, setChosen] = useState<Set<string>>(() => {
    const it = startWith ? [...walk(binder.manuscript)].find((x) => x.id === startWith) : undefined
    return new Set(it ? idsInside(it) : everything)
  })
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ExportResult | null>(null)

  const ids = scope === 'all' ? everything : [...walk(binder.manuscript)].map((i) => i.id).filter((id) => chosen.has(id))
  const words = ids.reduce((n, id) => n + (counts[id]?.words ?? 0), 0)
  const langs = manifest.languages.filter((l) => l.code !== 'primary')
  const exportLang = prefs.lang && langs.some((l) => l.code === prefs.lang) ? prefs.lang : 'primary'
  const ebook = prefs.format === 'epub' || prefs.format === 'fb2'
  const smf = prefs.look === 'smf' && !ebook
  const t = manifest.settings.text
  const pg = manifest.settings.page

  const toggle = (it: BinderItem, on: boolean): void => {
    const next = new Set(chosen)
    for (const id of idsInside(it)) on ? next.add(id) : next.delete(id)
    setChosen(next)
  }

  const run = async (): Promise<void> => {
    setBusy(true)
    setResult(null)
    try {
      await flush()
      await onSavePrefs(prefs)
      const r = await api().exportProject(path, { prefs, ids, defaultDir: pref('foliant:exportDir') || undefined })
      if (r.ok) {
        try {
          localStorage.setItem('foliant:exportDir', r.path.replace(/[\\/][^\\/]*$/, ''))
        } catch {
          /* ignore */
        }
      }
      if (!(!r.ok && r.canceled)) setResult(r)
    } catch (e) {
      setResult({ ok: false, error: cleanError(e) })
    } finally {
      setBusy(false)
    }
  }

  const tree = (items: BinderItem[], depth: number): React.ReactNode =>
    items.map((it) => {
      const inside = idsInside(it)
      const all = inside.every((id) => chosen.has(id))
      const some = !all && inside.some((id) => chosen.has(id))
      return (
        <div key={it.id}>
          <label className="export-row" style={{ paddingLeft: 6 + depth * 16 }}>
            <input
              type="checkbox"
              checked={chosen.has(it.id)}
              ref={(el) => {
                if (el) el.indeterminate = chosen.has(it.id) && some
              }}
              onChange={(e) => toggle(it, e.target.checked)}
              data-testid={`export-pick-${it.id}`}
            />
            <Icon name={it.kind} size={13} />
            <span className="export-row-title">{it.title || 'Untitled'}</span>
            <span className="muted export-row-words">{(counts[it.id]?.words ?? 0) > 0 ? (counts[it.id]?.words ?? 0).toLocaleString() : ''}</span>
          </label>
          {it.children.length > 0 && tree(it.children, depth + 1)}
        </div>
      )
    })

  return (
    <div className="modal-backdrop" onMouseDown={() => !busy && onClose()}>
      <div className="modal settings export" onMouseDown={(e) => e.stopPropagation()} data-testid="export-dialog">
        <div className="settings-head">
          <h3>Export</h3>
          <div className="segmented">
            <button type="button" className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')} data-testid="export-scope-all">
              Whole manuscript
            </button>
            <button type="button" className={scope === 'some' ? 'on' : ''} onClick={() => setScope('some')} data-testid="export-scope-some">
              Choose chapters & scenes
            </button>
          </div>
        </div>

        {scope === 'some' && (
          <section>
            <div className="export-tree" data-testid="export-tree">
              {tree(binder.manuscript, 0)}
            </div>
            <div className="row-gap">
              <button type="button" className="btn small" onClick={() => setChosen(new Set(everything))}>
                Select all
              </button>
              <button type="button" className="btn small" onClick={() => setChosen(new Set())}>
                Clear
              </button>
            </div>
          </section>
        )}

        {langs.length > 0 && (
          <section>
            <h4>Language</h4>
            <div className="segmented" data-testid="export-lang">
              {[manifest.languages.find((l) => l.code === 'primary') ?? { code: 'primary', name: 'Original' }, ...langs].map((l) => (
                <button key={l.code} type="button" className={exportLang === l.code ? 'on' : ''} onClick={() => set({ lang: l.code })} data-testid={`export-lang-${l.code}`}>
                  {l.name}
                </button>
              ))}
            </div>
            {exportLang !== 'primary' && (
              <p className="hint">Titles use the translated titles where you've written them. Scenes not translated yet are exported in the original.</p>
            )}
          </section>
        )}

        <section>
          <h4>Format</h4>
          <div className="format-grid" role="radiogroup">
            {FORMATS.map((f) => (
              <button
                key={f.id}
                type="button"
                role="radio"
                aria-checked={prefs.format === f.id}
                className={`format-card ${prefs.format === f.id ? 'on' : ''}`}
                onClick={() => set({ format: f.id })}
                data-testid={`export-format-${f.id}`}
              >
                <b>
                  {f.title} <span className="muted">{f.ext}</span>
                </b>
                <span>{f.hint}</span>
              </button>
            ))}
          </div>
        </section>

        <section>
          <h4>Look</h4>
          {ebook ? (
            <p className="hint">E-books flow to fit the reader's screen, and readers can change the font. Your font, indents and scene separators are kept as the starting look.</p>
          ) : (
            <>
              <label className="check">
                <input type="radio" name="look" checked={prefs.look === 'project'} onChange={() => set({ look: 'project' })} data-testid="export-look-project" />
                <span>
                  As in Foliant <span className="muted">· {t.fontFamily} {t.fontSizePt} pt, line spacing {t.lineSpacing}, {pg.paper === 'Custom' ? `${pg.widthMm}×${pg.heightMm} mm` : pg.paper}</span>
                </span>
              </label>
              <label className="check">
                <input type="radio" name="look" checked={prefs.look === 'smf'} onChange={() => set({ look: 'smf' })} data-testid="export-look-smf" />
                <span>
                  Standard manuscript format <span className="muted">· for agents and publishers: 12 pt, double-spaced, 1-inch margins, name / title / page in the header</span>
                </span>
              </label>
              {smf && (
                <div className="smf-box">
                  <label className="inline">
                    Font
                    <select value={prefs.smfFont} onChange={(e) => set({ smfFont: e.target.value as ExportPrefs['smfFont'] })}>
                      <option>Times New Roman</option>
                      <option>Courier New</option>
                    </select>
                  </label>
                  <label>
                    Your name and contact details <span className="muted">(top left of the title page)</span>
                    <textarea
                      rows={3}
                      value={prefs.contact}
                      placeholder={'Legal name\nAddress\nE-mail · phone'}
                      onChange={(e) => set({ contact: e.target.value })}
                      data-testid="export-contact"
                    />
                  </label>
                </div>
              )}
            </>
          )}
        </section>

        <section>
          <h4>Include</h4>
          <div className="check-grid">
            <label className="check">
              <input type="checkbox" checked={prefs.titlePage} onChange={(e) => set({ titlePage: e.target.checked })} data-testid="export-title-page" /> Title page
            </label>
            <label className="check">
              <input type="checkbox" checked={prefs.partTitles} onChange={(e) => set({ partTitles: e.target.checked })} /> Part titles
            </label>
            <label className="check">
              <input type="checkbox" checked={prefs.chapterTitles} onChange={(e) => set({ chapterTitles: e.target.checked })} data-testid="export-chapter-titles" /> Chapter titles
            </label>
            <label className="check">
              <input type="checkbox" checked={prefs.sceneTitles} onChange={(e) => set({ sceneTitles: e.target.checked })} data-testid="export-scene-titles" /> Scene titles
            </label>
          </div>
          {!prefs.sceneTitles && !smf && (
            <label className="inline">
              Between scenes
              <input value={prefs.separator} onChange={(e) => set({ separator: e.target.value })} data-testid="export-separator" />
            </label>
          )}
          <label className="inline wide">
            Author
            <input value={prefs.author} placeholder="Name on the title page" onChange={(e) => set({ author: e.target.value })} data-testid="export-author" />
          </label>
        </section>

        {result && (
          <div className={`banner ${result.ok ? 'info' : 'error'}`} data-testid="export-result">
            {result.ok ? (
              <>
                <Icon name="check" /> Exported {result.words.toLocaleString()} words to <b className="export-file">{result.path.split(/[\\/]/).pop()}</b>
                {result.untranslated ? <span className="muted"> ({result.untranslated} not translated yet, so in the original)</span> : null}
                <span className="grow" />
                <button type="button" className="btn small" onClick={() => void api().openExported(result.path)}>
                  Open
                </button>
                <button type="button" className="btn small" onClick={() => void api().showExported(result.path)}>
                  Show in folder
                </button>
              </>
            ) : (
              <>Couldn't export: {result.error}</>
            )}
          </div>
        )}

        <div className="modal-foot">
          <span className="muted">
            {ids.length === 0 ? 'Nothing chosen' : `${words.toLocaleString()} words`}
          </span>
          <span className="grow" />
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {result?.ok ? 'Done' : 'Cancel'}
          </button>
          <button type="button" className="btn primary" onClick={() => void run()} disabled={busy || ids.length === 0} data-testid="export-run">
            {busy ? 'Exporting…' : 'Export…'}
          </button>
        </div>
      </div>
    </div>
  )
}
