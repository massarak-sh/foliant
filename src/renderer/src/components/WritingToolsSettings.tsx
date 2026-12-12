import { useEffect, useState } from 'react'
import type { AppPrefs, WritingToolsState } from '../../../shared/types'
import { api } from '../api'

/** App-wide: Grammarly / ProWritingAid support and Foliant's own spelling check. Saved at once. */
export function WritingToolsSettings(): React.JSX.Element {
  const [st, setSt] = useState<WritingToolsState | null>(null)
  const [err, setErr] = useState('')

  useEffect(() => {
    void api().writingToolsState().then(setSt).catch(() => undefined)
    return api().onWritingTools(setSt)
  }, [])

  const save = async (p: Partial<AppPrefs>): Promise<void> => {
    setErr('')
    try {
      setSt(await api().saveAppPrefs(p))
    } catch (e) {
      setErr(String((e as Error)?.message ?? e))
    }
  }

  if (!st) return <p className="hint">Loading…</p>
  const g = st.prefs.grammarTools
  return (
    <div data-testid="writing-tools">
      <p className="hint">These settings are the same for all your projects and take effect right away.</p>
      <section>
        <h4>Grammarly and ProWritingAid</h4>
        <p className="hint">
          Install the <b>desktop</b> app of Grammarly (Grammarly for Windows) or ProWritingAid (Desktop Everywhere) and they check
          your text right on the page, as in Word. They read the page through Windows' accessibility interface, which Foliant
          turns on for them.
        </p>
        <label className="check">
          <input type="radio" name="grammar" checked={g === 'auto'} onChange={() => void save({ grammarTools: 'auto' })} data-testid="grammar-auto" />
          <span>
            <b>Automatically</b> when Grammarly or ProWritingAid is running <span className="muted">(recommended)</span>
          </span>
        </label>
        <label className="check">
          <input type="radio" name="grammar" checked={g === 'on'} onChange={() => void save({ grammarTools: 'on' })} data-testid="grammar-on" />
          <span>
            <b>Always</b> <span className="muted">(try this if your tool doesn't notice Foliant)</span>
          </span>
        </label>
        <label className="check">
          <input type="radio" name="grammar" checked={g === 'off'} onChange={() => void save({ grammarTools: 'off' })} data-testid="grammar-off" />
          <span>
            <b>Never</b> <span className="muted">(a tiny bit faster with very long chapters)</span>
          </span>
        </label>
        <p className="small" data-testid="grammar-status">
          {st.detected.length ? `Found running: ${st.detected.join(' and ')}. ` : 'Neither is running right now. '}
          {st.accessibility ? 'They can see your text now.' : g === 'off' ? '' : 'Foliant switches on as soon as one of them starts (it looks once a minute).'}
        </p>
        <p className="hint">
          Every way of fixing text works: accepting suggestions on the page, or copying a whole scene into their editor and
          pasting it back. When you paste over a whole scene, Foliant first keeps the old text as a snapshot, so you can always
          compare or go back.
        </p>
      </section>
      <section>
        <h4>Spelling</h4>
        <label className="check">
          <input type="checkbox" checked={st.prefs.spellcheck} onChange={(e) => void save({ spellcheck: e.target.checked })} data-testid="spellcheck-toggle" />
          <span>
            Underline misspelled words in red <span className="muted">(Windows' own dictionaries; turn this off if Grammarly or ProWritingAid already underline them)</span>
          </span>
        </label>
      </section>
      {err && <p className="err-text">{err}</p>}
    </div>
  )
}
