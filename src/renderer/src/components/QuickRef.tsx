import { useEffect, useState } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import TextAlign from '@tiptap/extension-text-align'
import Highlight from '@tiptap/extension-highlight'
import type { OpenedProject } from '../../../shared/types'
import { allItems, findItem } from '../../../shared/binder'
import { api } from '../api'
import { cleanError } from '../App'
import { CommentMark } from '../editor/comments'

/**
 * Quick reference: a small separate window showing another scene, read-only, to look at while
 * writing. Opened from the binder (right-click → Open as quick reference).
 */
export function QuickRefWindow({ projectPath, initialId }: { projectPath: string; initialId: string }): React.JSX.Element {
  const [project, setProject] = useState<OpenedProject | null>(null)
  const [id, setId] = useState(initialId)
  const [error, setError] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  const editor = useEditor({
    extensions: [StarterKit.configure({ link: false }), TextAlign.configure({ types: ['heading', 'paragraph'] }), Highlight, CommentMark],
    editable: false,
    content: null,
    editorProps: { attributes: { 'data-testid': 'quickref-text' } }
  })

  // Re-read the project and the text whenever the window comes to the front, so it is never stale.
  useEffect(() => {
    const bump = (): void => setVersion((v) => v + 1)
    window.addEventListener('focus', bump)
    const t = setInterval(bump, 5000)
    return () => {
      window.removeEventListener('focus', bump)
      clearInterval(t)
    }
  }, [])

  useEffect(() => {
    void api()
      .openProject(projectPath)
      .then(setProject)
      .catch((e) => setError(cleanError(e)))
  }, [projectPath, version])

  useEffect(() => {
    if (!editor) return
    void api()
      .loadDoc(projectPath, id)
      .then((d) => {
        if (JSON.stringify(editor.getJSON()) !== JSON.stringify(d.content)) editor.commands.setContent(d.content, { emitUpdate: false })
      })
      .catch((e) => setError(cleanError(e)))
  }, [editor, projectPath, id, version])

  const item = project ? findItem(project.binder, id) : undefined
  useEffect(() => {
    document.title = item ? `${item.title} · Quick reference` : 'Quick reference'
  }, [item])

  const style = project?.manifest.settings.text
  const items = project ? allItems({ ...project.binder, trash: [] }) : []
  return (
    <div className="quickref-window">
      <div className="quickref-bar">
        <select value={id} onChange={(e) => setId(e.target.value)} data-testid="quickref-pick">
          {items.map((it) => (
            <option key={it.id} value={it.id}>
              {it.title}
            </option>
          ))}
          {!item && <option value={id}>(moved to the trash)</option>}
        </select>
      </div>
      {error && <div className="banner error">{error}</div>}
      <div className="quickref-scroll">
        <div
          className="ref-text"
          style={style ? { fontFamily: `"${style.fontFamily}", "EB Garamond", serif`, fontSize: `${style.fontSizePt}pt`, lineHeight: style.lineSpacing * 1.2 } : undefined}
        >
          <EditorContent editor={editor} />
        </div>
      </div>
    </div>
  )
}
