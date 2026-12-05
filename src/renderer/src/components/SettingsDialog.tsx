import { useState } from 'react'
import type { Manifest, PageSetup } from '../../../shared/types'
import { DEFAULT_SETTINGS } from '../../../shared/types'
import { api } from '../api'
import { BackupDialog } from './BackupDialog'
import type { OpenedProject } from '../../../shared/types'
import { COMMON_LANGUAGES, PRIMARY, codeForName } from '../../../shared/translation'

const FONTS = ['EB Garamond', 'Times New Roman', 'Georgia', 'Cambria', 'Palatino Linotype', 'Book Antiqua', 'Garamond', 'Calibri', 'Arial', 'Courier New']

const PAPERS: Record<Exclude<PageSetup['paper'], 'Custom'>, [number, number]> = {
  A4: [210, 297],
  Letter: [215.9, 279.4],
  A5: [148, 210],
  B5: [176, 250]
}

export type SettingsTab = 'writing' | 'languages' | 'backups'

interface Props {
  manifest: Manifest
  path: string
  onClose: () => void
  onSave: (m: Manifest) => Promise<void>
  /** Which tab to open on. */
  initialTab?: SettingsTab
  /** A backup was restored as a separate project. */
  onRestored: (p: OpenedProject) => void
}

export function SettingsDialog({ manifest, path, onClose, onSave, initialTab = 'writing', onRestored }: Props): React.JSX.Element {
  const [m, setM] = useState<Manifest>(structuredClone(manifest))
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const [newLang, setNewLang] = useState('')
  const addLanguage = (): void => {
    const name = newLang.trim()
    if (!name) return
    const code = codeForName(name, m.languages.map((l) => l.code))
    setM({ ...m, languages: [...m.languages, { code, name: name[0].toUpperCase() + name.slice(1) }] })
    setNewLang('')
  }
  const setLang = (code: string, patch: { name?: string; title?: string }): void =>
    setM({ ...m, languages: m.languages.map((l) => (l.code === code ? { ...l, ...patch } : l)) })
  const t = m.settings.text
  const p = m.settings.page
  const setText = (patch: Partial<typeof t>): void => setM({ ...m, settings: { ...m.settings, text: { ...t, ...patch } } })
  const setPage = (patch: Partial<PageSetup>): void => setM({ ...m, settings: { ...m.settings, page: { ...p, ...patch } } })
  const num = (v: string, min: number, max: number, fallback: number): number => {
    const n = Number(v.replace(',', '.'))
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal settings" onMouseDown={(e) => e.stopPropagation()} data-testid="settings-dialog">
      <div className="settings-head">
        <h3>Project settings</h3>
        <div className="segmented">
          <button type="button" className={tab === 'writing' ? 'on' : ''} onClick={() => setTab('writing')} data-testid="settings-tab-writing">
            Writing
          </button>
          <button type="button" className={tab === 'languages' ? 'on' : ''} onClick={() => setTab('languages')} data-testid="settings-tab-languages">
            Languages
          </button>
          <button type="button" className={tab === 'backups' ? 'on' : ''} onClick={() => setTab('backups')} data-testid="settings-backups">
            Backups
          </button>
        </div>
      </div>
      {tab === 'backups' && (
        <>
          <p className="hint">Backup settings are the same for all your projects.</p>
          <BackupDialog embedded projectPath={path} projectTitle={m.title} onClose={onClose} onRestored={onRestored} />
        </>
      )}
      <form
        id="settings-form"
        style={tab !== 'backups' ? undefined : { display: 'none' }}
        onSubmit={async (e) => {
          e.preventDefault()
          await onSave(m)
          onClose()
        }}
      >

        {tab === 'languages' && (
          <section data-testid="languages">
            <h4>Language versions</h4>
            <p className="hint">
              Add a language to write a translation of your scenes side by side with the original. Turn it on with the language
              menu above the page. Each translation has its own snapshots, comments and word counts, and you can export it on its own.
            </p>
            <div className="lang-list">
              {m.languages.map((l) => (
                <div className="lang-row" key={l.code}>
                  <input
                    value={l.name}
                    onChange={(e) => setLang(l.code, { name: e.target.value })}
                    aria-label="Language name"
                    title={l.code === PRIMARY ? 'What to call the original, e.g. Russian' : 'Language name'}
                  />
                  {l.code === PRIMARY ? (
                    <span className="muted lang-orig">the original</span>
                  ) : (
                    <>
                      <input
                        value={l.title ?? ''}
                        placeholder={`Book title in ${l.name || 'this language'}`}
                        onChange={(e) => setLang(l.code, { title: e.target.value })}
                        aria-label="Translated book title"
                      />
                      <button
                        type="button"
                        className="btn subtle small"
                        title="Remove this language from the list. The translated text stays in the project folder and comes back if you add the language again."
                        onClick={() => setM({ ...m, languages: m.languages.filter((x) => x.code !== l.code) })}
                      >
                        Remove
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
            <div className="row">
              <input
                list="lang-list"
                value={newLang}
                placeholder="Add a language, e.g. English"
                onChange={(e) => setNewLang(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addLanguage()
                  }
                }}
                className="grow"
                data-testid="new-language"
              />
              <datalist id="lang-list">
                {COMMON_LANGUAGES.filter((c) => !m.languages.some((l) => l.name.toLowerCase() === c.name.toLowerCase())).map((c) => (
                  <option key={c.code} value={c.name} />
                ))}
              </datalist>
              <button type="button" className="btn" onClick={addLanguage} disabled={!newLang.trim()} data-testid="add-language">
                Add
              </button>
            </div>
          </section>
        )}

        <div style={tab === 'writing' ? undefined : { display: 'none' }}>
        <section>
          <h4>Project</h4>
          <label>
            Title
            <input value={m.title} onChange={(e) => setM({ ...m, title: e.target.value })} />
          </label>
          <label>
            Author
            <input value={m.author ?? ''} onChange={(e) => setM({ ...m, author: e.target.value })} />
          </label>
        </section>

        <section>
          <h4>How the text looks</h4>
          <p className="hint">Used while you write and, by default, when you export.</p>
          <div className="grid2">
            <label>
              Font
              <input list="font-list" value={t.fontFamily} onChange={(e) => setText({ fontFamily: e.target.value })} data-testid="font-input" />
              <datalist id="font-list">
                {FONTS.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </label>
            <label>
              Size (pt)
              <input type="number" step="0.5" min="6" max="48" value={t.fontSizePt} onChange={(e) => setText({ fontSizePt: num(e.target.value, 6, 48, 12) })} />
            </label>
            <label>
              Line spacing
              <input type="number" step="0.05" min="0.8" max="3" value={t.lineSpacing} onChange={(e) => setText({ lineSpacing: num(e.target.value, 0.8, 3, 1.1) })} />
            </label>
            <label>
              First-line indent (em)
              <input type="number" step="0.25" min="0" max="5" value={t.firstLineIndentEm} onChange={(e) => setText({ firstLineIndentEm: num(e.target.value, 0, 5, 1.5) })} />
            </label>
            <label>
              Space after paragraph (pt)
              <input type="number" step="1" min="0" max="36" value={t.paragraphSpacingPt} onChange={(e) => setText({ paragraphSpacingPt: num(e.target.value, 0, 36, 0) })} />
            </label>
          </div>
          <div className="preview" style={{ fontFamily: `"${t.fontFamily}", serif`, fontSize: `${t.fontSizePt}pt`, lineHeight: t.lineSpacing * 1.2 }}>
            <p style={{ textIndent: 0, marginBottom: `${t.paragraphSpacingPt}pt` }}>The rain had stopped by the time she reached the bridge, but the river still ran high and loud.</p>
            <p style={{ textIndent: `${t.firstLineIndentEm}em` }}>She did not look back. There was nothing behind her worth the turning.</p>
          </div>
          <button type="button" className="btn small" onClick={() => setM({ ...m, settings: { ...m.settings, text: { ...DEFAULT_SETTINGS.text } } })}>
            Reset to EB Garamond 12 · 1.1
          </button>
        </section>

        <section>
          <h4>Page</h4>
          <div className="grid2">
            <label>
              Paper
              <select
                value={p.paper}
                onChange={(e) => {
                  const paper = e.target.value as PageSetup['paper']
                  if (paper === 'Custom') setPage({ paper })
                  else setPage({ paper, widthMm: PAPERS[paper][0], heightMm: PAPERS[paper][1] })
                }}
              >
                {Object.keys(PAPERS).map((k) => (
                  <option key={k}>{k}</option>
                ))}
                <option>Custom</option>
              </select>
            </label>
            <label>
              Margins (mm)
              <input
                type="number"
                min="5"
                max="60"
                value={p.marginLeftMm}
                onChange={(e) => {
                  const v = num(e.target.value, 5, 60, 25)
                  setPage({ marginLeftMm: v, marginRightMm: v, marginTopMm: v, marginBottomMm: v })
                }}
              />
            </label>
            {p.paper === 'Custom' && (
              <>
                <label>
                  Width (mm)
                  <input type="number" value={p.widthMm} onChange={(e) => setPage({ widthMm: num(e.target.value, 80, 400, 210) })} />
                </label>
                <label>
                  Height (mm)
                  <input type="number" value={p.heightMm} onChange={(e) => setPage({ heightMm: num(e.target.value, 100, 500, 297) })} />
                </label>
              </>
            )}
          </div>
          <p className="hint">The writing column has the same width as the text on a printed page, so lines break where they will on paper.</p>
        </section>

        <section>
          <h4>Daily goal</h4>
          <label className="inline">
            <input
              type="number"
              min="0"
              step="50"
              value={m.settings.dailyGoal}
              onChange={(e) => setM({ ...m, settings: { ...m.settings, dailyGoal: num(e.target.value, 0, 100000, 0) } })}
            />{' '}
            words a day <span className="muted">(0 = no goal)</span>
          </label>
        </section>
        </div>

      </form>
        <div className="row between">
          <button type="button" className="btn subtle" onClick={() => void api().showInFolder(path)}>
            Show project folder
          </button>
          <div className="row">
            {tab !== 'backups' && (
              <button type="button" className="btn" onClick={onClose}>
                Cancel
              </button>
            )}
            <button type="submit" form="settings-form" className="btn primary" data-testid="save-settings">
              {tab !== 'backups' ? 'Save' : 'Done'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
