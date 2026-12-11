import { Extension } from '@tiptap/core'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { Editor } from '@tiptap/core'
import { findAll, searchRegex, type SearchOptions } from '../../../shared/search'

export interface HighlightQuery extends SearchOptions {
  query: string
  /** The match that is "current" (shown stronger). */
  current?: number
}

interface SearchState {
  q: HighlightQuery | null
  deco: DecorationSet
}

export const searchKey = new PluginKey<SearchState>('foliantSearch')

/**
 * The document's text laid out like docToText (blocks separated by a newline), with a map back to
 * document positions, so a match found in the text can be highlighted or selected in the editor.
 */
function flatten(doc: PMNode): { text: string; pos: number[] } {
  let text = ''
  const pos: number[] = []
  let first = true
  doc.descendants((node, at) => {
    if (node.isTextblock) {
      if (!first) {
        text += '\n'
        pos.push(at)
      }
      first = false
      return true
    }
    if (node.isText) {
      const t = node.text ?? ''
      for (let i = 0; i < t.length; i++) pos.push(at + i)
      text += t
      return false
    }
    if (node.type.name === 'hardBreak') {
      text += '\n'
      pos.push(at)
    }
    return true
  })
  return { text, pos }
}

/** Document ranges of every match, in order. */
export function matchesIn(doc: PMNode, q: HighlightQuery | null): { from: number; to: number }[] {
  if (!q?.query.trim()) return []
  const re = searchRegex(q.query, q)
  const { text, pos } = flatten(doc)
  return findAll(text, re).map(([s, e]) => ({ from: pos[s], to: pos[e - 1] + 1 }))
}

const build = (doc: PMNode, q: HighlightQuery | null): DecorationSet =>
  DecorationSet.create(
    doc,
    matchesIn(doc, q).map((m, i) => Decoration.inline(m.from, m.to, { class: i === q?.current ? 'search-hit current' : 'search-hit' }))
  )

/** Highlights search matches in the text (it never changes the document). */
export const SearchHighlight = Extension.create({
  name: 'searchHighlight',
  addProseMirrorPlugins() {
    return [
      new Plugin<SearchState>({
        key: searchKey,
        state: {
          init: (): SearchState => ({ q: null, deco: DecorationSet.empty }),
          apply(tr, value): SearchState {
            const meta = tr.getMeta(searchKey) as { q: HighlightQuery | null } | undefined
            if (meta) return { q: meta.q, deco: build(tr.doc, meta.q) }
            if (tr.docChanged) return { q: value.q, deco: value.q ? build(tr.doc, value.q) : DecorationSet.empty }
            return value
          }
        },
        props: {
          decorations(state) {
            return searchKey.getState(state)?.deco
          }
        }
      })
    ]
  }
})

export function setHighlight(editor: Editor, q: HighlightQuery | null): void {
  if (editor.isDestroyed) return
  const cur = searchKey.getState(editor.state)?.q ?? null
  if (JSON.stringify(cur) === JSON.stringify(q)) return
  editor.view.dispatch(editor.state.tr.setMeta(searchKey, { q }).setMeta('addToHistory', false))
}

/** Selects the n-th match and scrolls it into the middle of the view (focus: put the cursor there). */
export function selectMatch(editor: Editor, q: HighlightQuery, n: number, focus = true): boolean {
  if (editor.isDestroyed) return false
  const all = matchesIn(editor.state.doc, q)
  const m = all[Math.min(n, all.length - 1)]
  if (!m) return false
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, m.from, m.to)))
  if (focus) editor.view.focus()
  requestAnimationFrame(() => {
    const dom = editor.view.domAtPos(m.from)
    const el = (dom.node.nodeType === 1 ? dom.node : dom.node.parentElement) as HTMLElement | null
    el?.scrollIntoView({ block: 'center' })
  })
  return true
}
