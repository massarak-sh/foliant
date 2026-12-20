import { useEffect, useRef } from 'react'
import type { SearchHit } from '../../../shared/search'
import { Icon } from './Icon'

export interface SearchState {
  query: string
  matchCase: boolean
  wholeWord: boolean
}

interface Props {
  width: number
  state: SearchState
  onState: (s: SearchState) => void
  hits: SearchHit[] | null
  busy: boolean
  /** The match shown in the editor. */
  current: { id: string; n: number } | null
  onPick: (id: string, n: number) => void
  onClose: () => void
  /** Bumped to put the cursor back into the search box. */
  focusTick: number
}

/** Project search: takes the binder's place while it is open. */
export function SearchPanel({ width, state, onState, hits, busy, current, onPick, onClose, focusTick }: Props): React.JSX.Element {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [focusTick])

  const total = hits?.reduce((n, h) => n + h.count, 0) ?? 0
  const flat = hits?.flatMap((h) => Array.from({ length: h.count }, (_, n) => ({ id: h.id, n }))) ?? []
  const at = current ? flat.findIndex((x) => x.id === current.id && x.n === current.n) : -1
  const go = (step: number): void => {
    if (!flat.length) return
    const i = at < 0 ? (step > 0 ? 0 : flat.length - 1) : (at + step + flat.length) % flat.length
    onPick(flat[i].id, flat[i].n)
  }

  return (
    <nav className="binder search-panel" style={{ width }} aria-label="Search" data-testid="search-panel">
      <div className="search-head">
        <div className="search-box">
          <Icon name="search" size={14} />
          <input
            ref={input}
            type="text"
            value={state.query}
            placeholder="Search the project"
            onChange={(e) => onState({ ...state, query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose()
              else if (e.key === 'Enter') {
                e.preventDefault()
                go(e.shiftKey ? -1 : 1)
              }
            }}
            aria-label="Search the project"
            data-testid="search-input"
          />
          <button className="icon-btn subtle" onClick={onClose} title="Close search (Esc) and go back to the binder" aria-label="Close search" data-testid="close-search">
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="search-opts">
          <label title="Only find the same capital and small letters">
            <input type="checkbox" checked={state.matchCase} onChange={(e) => onState({ ...state, matchCase: e.target.checked })} /> Match case
          </label>
          <label title="Don't find the word inside longer words">
            <input type="checkbox" checked={state.wholeWord} onChange={(e) => onState({ ...state, wholeWord: e.target.checked })} /> Whole words
          </label>
        </div>
        {state.query.trim() && hits && (
          <div className="search-summary">
            <span data-testid="search-summary">
              {total === 0 && !hits.length
                ? busy
                  ? 'Searching…'
                  : 'Nothing found'
                : at >= 0
                  ? `${(at + 1).toLocaleString()} of ${total.toLocaleString()} in ${hits.length} ${hits.length === 1 ? 'item' : 'items'}`
                  : `${total.toLocaleString()} ${total === 1 ? 'match' : 'matches'} in ${hits.length} ${hits.length === 1 ? 'item' : 'items'}`}
            </span>
            <span className="grow" />
            {flat.length > 0 && (
              <>
                <button className="icon-btn subtle" onClick={() => go(-1)} title="Previous match (Shift+Enter)" aria-label="Previous match">
                  <span className="flip"><Icon name="chevron" size={14} /></span>
                </button>
                <button className="icon-btn subtle" onClick={() => go(1)} title="Next match (Enter)" aria-label="Next match" data-testid="search-next">
                  <Icon name="chevron" size={14} />
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <div className="search-results" data-testid="search-results">
        {hits?.map((h, i) => (
          <div key={h.id} className="search-hit-item">
            {(i === 0 || hits[i - 1].area !== h.area) && h.area !== 'manuscript' && <div className="area-title">{h.area === 'trash' ? 'Trash' : 'Scraps'}</div>}
            <button className={`search-item-title ${current?.id === h.id ? 'on' : ''}`} onClick={() => onPick(h.id, 0)} data-testid={`search-item-${h.title}`}>
              <span className="title">{h.title || 'Untitled'}</span>
              <span className="count">{h.count || (h.inTitle ? 'title' : '')}</span>
            </button>
            {h.snippets.map((s) => (
              <button
                key={s.n}
                className={`search-snippet ${current?.id === h.id && current.n === s.n ? 'on' : ''}`}
                onClick={() => onPick(h.id, s.n)}
                data-testid="search-snippet"
              >
                {s.before}
                <mark>{s.match}</mark>
                {s.after}
              </button>
            ))}
            {h.count > h.snippets.length && <div className="search-more muted small">and {h.count - h.snippets.length} more (use the arrows above)</div>}
          </div>
        ))}
        {!state.query.trim() && <p className="muted small search-hint">Type a word or phrase to find it in every scene, including the scraps and the trash. Press Enter to jump from one match to the next.</p>}
      </div>
    </nav>
  )
}
