import { useEffect, useRef, useState } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Highlight from '@tiptap/extension-highlight'
import { Placeholder } from '@tiptap/extensions'
import type { RichDoc } from '../../../shared/types'
import { api } from '../api'
import { registerFlusher } from '../flush'
import { EmDash } from '../editor/pagination'
import { formatWhen } from './Snapshots'

type Scope = 'item' | 'project'

interface Props {
  projectPath: string
  itemId: string | null
  itemTitle: string
  scope: Scope
  onScope: (s: Scope) => void
}

const SAVE_MS = 700

/** Free notes: one page per binder item, plus one for the whole project. */
export function NotesPanel({ projectPath, itemId, itemTitle, scope, onScope }: Props): React.JSX.Element {
  const noteId = scope === 'project' ? 'project' : itemId
  return (
    <div className="panel notes">
      <div className="segmented small-seg">
        <button className={scope === 'item' ? 'on' : ''} onClick={() => onScope('item')} data-testid="notes-item">
          This item
        </button>
        <button className={scope === 'project' ? 'on' : ''} onClick={() => onScope('project')} data-testid="notes-project">
          Whole project
        </button>
      </div>
      {noteId ? (
        <NotePage key={noteId} projectPath={projectPath} noteId={noteId} placeholder={scope === 'project' ? 'Notes for the whole book: characters, places, ideas, to-dos…' : `Notes about “${itemTitle}”…`} />
      ) : (
        <p className="muted center">Select an item in the binder.</p>
      )}
    </div>
  )
}

function NotePage({ projectPath, noteId, placeholder }: { projectPath: string; noteId: string; placeholder: string }): React.JSX.Element {
  const [loaded, setLoaded] = useState(false)
  const [state, setState] = useState<{ kind: 'saved'; at: string } | { kind: 'pending' } | { kind: 'error'; message: string }>({ kind: 'saved', at: '' })
  const dirty = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const editorRef = useRef<ReturnType<typeof useEditor>>(null)

  const save = async (): Promise<void> => {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
    const ed = editorRef.current
    if (!ed || !dirty.current) return
    dirty.current = false
    try {
      const n = await api().saveNote(projectPath, noteId, ed.getJSON() as RichDoc)
      if (!dirty.current) setState({ kind: 'saved', at: n.modified })
    } catch (e) {
      dirty.current = true
      setState({ kind: 'error', message: String((e as Error).message ?? e) })
      timer.current = setTimeout(() => void save(), 3000)
    }
  }
  const saveRef = useRef(save)
  saveRef.current = save

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [3] }, codeBlock: false, code: false, link: { openOnClick: false, autolink: true } }),
      Highlight,
      EmDash,
      Placeholder.configure({ placeholder })
    ],
    content: null,
    editable: false,
    editorProps: { attributes: { class: 'note-prose', spellcheck: 'true', 'data-testid': 'note-editor' } },
    onUpdate: () => {
      dirty.current = true
      setState({ kind: 'pending' })
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => void saveRef.current(), SAVE_MS)
    }
  })
  editorRef.current = editor

  useEffect(() => {
    if (!editor) return
    let alive = true
    void api()
      .loadNote(projectPath, noteId)
      .then((n) => {
        if (!alive) return
        editor.commands.setContent(n.content, { emitUpdate: false })
        editor.setEditable(true)
        setState({ kind: 'saved', at: n.modified })
        setLoaded(true)
      })
      .catch((e) => alive && setState({ kind: 'error', message: String((e as Error).message ?? e) }))
    const unregister = registerFlusher(() => saveRef.current())
    return () => {
      alive = false
      unregister()
      void saveRef.current()
    }
  }, [editor, projectPath, noteId])

  return (
    <>
      <div className={`note-page ${loaded ? '' : 'loading'}`} onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault()
          editor?.commands.focus('end')
        }
      }}>
        <EditorContent editor={editor} />
      </div>
      <div className="note-status muted small" data-testid="note-status">
        {state.kind === 'pending' ? 'Saving…' : state.kind === 'error' ? `Not saved yet, retrying (${state.message})` : state.at ? `Saved · ${formatWhen(state.at)}` : ''}
      </div>
    </>
  )
}
