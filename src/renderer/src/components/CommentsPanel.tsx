import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import type { CommentRecord } from '../../../shared/types'
import { findAnchors, type Anchor } from '../editor/comments'
import { formatWhen } from './Snapshots'
import { Icon } from './Icon'

interface Props {
  editor: Editor | null
  docTitle: string
  comments: CommentRecord[] | null
  update: (fn: (list: CommentRecord[]) => CommentRecord[]) => void
  active: string | null
  onActive: (id: string | null) => void
  /** Id of a comment just created, whose text box should get the cursor. */
  focusId: string | null
  onFocused: () => void
  onAdd: () => void
  /** The editor and the comments belong to the same scene (false for a moment while switching). */
  ready: boolean
}

const now = (): string => new Date().toISOString()

/** Removes one comment's anchor from the text. */
export function removeAnchor(editor: Editor, id: string): void {
  const type = editor.schema.marks.comment
  if (!type) return
  const { state } = editor.view
  editor.view.dispatch(state.tr.removeMark(0, state.doc.content.size, type.create({ id })))
}

export function CommentsPanel({ editor, docTitle, comments, update, active, onActive, focusId, onFocused, onAdd, ready }: Props): React.JSX.Element {
  // Re-read the anchors whenever the text changes.
  const [, force] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (!editor) return
    editor.on('update', force)
    editor.on('selectionUpdate', force)
    return () => {
      editor.off('update', force)
      editor.off('selectionUpdate', force)
    }
  }, [editor])
  const anchors: Anchor[] = editor ? findAnchors(editor.state.doc) : []
  const anchorOf = new Map(anchors.map((a) => [a.id, a]))
  const [showResolved, setShowResolved] = useState(false)

  // Keep the comment list in step with the text: a comment whose anchor came back (undo, restored
  // snapshot) is shown again, and an anchor pasted from another scene gets an empty comment.
  useEffect(() => {
    if (!comments || !ready) return
    const byId = new Map(comments.map((c) => [c.id, c]))
    const revive = anchors.filter((a) => byId.get(a.id)?.deleted)
    const unknown = anchors.filter((a) => !byId.has(a.id))
    if (!revive.length && !unknown.length) return
    update((list) => [
      ...list.map((c) => (revive.some((a) => a.id === c.id) ? { ...c, deleted: false } : c)),
      ...unknown.map((a) => ({ id: a.id, text: '', quote: a.text, created: now(), modified: now() }))
    ])
  })

  if (!comments) return <div className="panel"><p className="muted center">Loading…</p></div>

  const live = comments.filter((c) => !c.deleted)
  const placed = anchors.map((a) => live.find((c) => c.id === a.id)).filter((c): c is CommentRecord => !!c)
  const open = placed.filter((c) => !c.resolved)
  const resolved = placed.filter((c) => c.resolved)
  const orphans = live.filter((c) => !anchorOf.has(c.id))
  const hasSelection = !!editor && !editor.state.selection.empty

  const goTo = (id: string): void => {
    onActive(id)
    const a = anchorOf.get(id)
    if (editor && a) editor.chain().focus().setTextSelection({ from: a.from, to: a.to }).scrollIntoView().run()
  }
  const patch = (id: string, p: Partial<CommentRecord>): void =>
    update((list) => list.map((c) => (c.id === id ? { ...c, ...p, modified: now() } : c)))
  const remove = (id: string): void => {
    if (editor) removeAnchor(editor, id)
    patch(id, { deleted: true })
    if (active === id) onActive(null)
  }

  const card = (c: CommentRecord, orphan = false): React.JSX.Element => {
    const a = anchorOf.get(c.id)
    return (
      <li key={c.id} className={`comment-card ${active === c.id ? 'active' : ''} ${c.resolved ? 'resolved' : ''}`} data-testid="comment-card" onMouseDown={() => onActive(c.id)}>
        <button className="comment-quote" onClick={() => goTo(c.id)} disabled={orphan} title={orphan ? 'The commented text was deleted' : 'Show in the text'}>
          {(a?.text ?? c.quote).slice(0, 140) || '…'}
        </button>
        <CommentText
          value={c.text}
          autoFocus={focusId === c.id}
          onFocused={onFocused}
          onChange={(text) => patch(c.id, { text })}
          // A comment left empty is dropped again.
          onBlurEmpty={() => remove(c.id)}
        />
        <div className="comment-foot">
          <span className="muted small">{formatWhen(c.modified || c.created)}</span>
          <span className="grow" />
          {!orphan && (
            <button className="btn small subtle" data-testid="comment-resolve" onClick={() => patch(c.id, { resolved: !c.resolved })}>
              {c.resolved ? 'Reopen' : <><Icon name="check" size={13} /> Resolve</>}
            </button>
          )}
          <button className="icon-btn subtle" title="Delete comment" aria-label="Delete comment" data-testid="comment-delete" onClick={() => remove(c.id)}>
            <Icon name="trash" size={13} />
          </button>
        </div>
      </li>
    )
  }

  return (
    <div className="panel comments">
      <div className="panel-head">Comments on “{docTitle}”</div>
      <button className="btn primary block" onMouseDown={(e) => e.preventDefault()} onClick={onAdd} disabled={!hasSelection} data-testid="panel-add-comment" title="Select some text first (Ctrl+Alt+M)">
        <Icon name="comment" /> Comment on the selected text
      </button>
      {placed.length + orphans.length === 0 && (
        <p className="hint">Select a word or a passage and click <b>Comment</b> in the toolbar (or press Ctrl+Alt+M). Comments aren't part of the text: they don't count as words and won't be exported.</p>
      )}
      <ul className="comment-list" data-testid="comment-list">
        {open.map((c) => card(c))}
      </ul>
      {resolved.length > 0 && (
        <>
          <button className="btn small subtle" onClick={() => setShowResolved((v) => !v)}>
            {showResolved ? 'Hide' : 'Show'} {resolved.length} resolved
          </button>
          {showResolved && <ul className="comment-list">{resolved.map((c) => card(c))}</ul>}
        </>
      )}
      {orphans.length > 0 && (
        <>
          <div className="panel-sub">On text that was deleted</div>
          <ul className="comment-list">{orphans.map((c) => card(c, true))}</ul>
        </>
      )}
    </div>
  )
}

function CommentText({ value, autoFocus, onFocused, onChange, onBlurEmpty }: { value: string; autoFocus: boolean; onFocused: () => void; onChange: (v: string) => void; onBlurEmpty: () => void }): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [text])
  useEffect(() => {
    if (autoFocus && ref.current) {
      ref.current.focus()
      onFocused()
    }
  }, [autoFocus, onFocused])
  return (
    <textarea
      ref={ref}
      className="comment-text"
      rows={1}
      placeholder="Write a comment…"
      value={text}
      data-testid="comment-text"
      onChange={(e) => {
        setText(e.target.value)
        onChange(e.target.value)
      }}
      onBlur={() => !text.trim() && onBlurEmpty()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') (e.target as HTMLTextAreaElement).blur()
      }}
    />
  )
}
