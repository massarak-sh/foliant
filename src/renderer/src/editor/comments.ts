import { Mark, mergeAttributes } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'

/**
 * Comment anchors. A comment is a `comment` mark (with the comment's id) on the commented text;
 * the comment itself lives in comments/<docId>.json. Several comments may overlap, and typing at
 * the edge of a comment does not stretch it.
 */
export const CommentMark = Mark.create({
  name: 'comment',
  inclusive: false,
  excludes: '',
  spanning: true,

  addAttributes() {
    return {
      id: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-comment'),
        renderHTML: (attrs) => (attrs.id ? { 'data-comment': attrs.id } : {})
      }
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-comment]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'comment' }), 0]
  }
})

export interface Anchor {
  id: string
  from: number
  to: number
  text: string
}

/** Every comment anchor in the document, in reading order (one entry per comment id). */
export function findAnchors(doc: PMNode): Anchor[] {
  const map = new Map<string, Anchor>()
  doc.descendants((node, pos) => {
    if (!node.isText) return
    for (const m of node.marks) {
      if (m.type.name !== 'comment' || !m.attrs.id) continue
      const id = String(m.attrs.id)
      const a = map.get(id)
      const end = pos + node.nodeSize
      if (a) {
        if (a.to < pos) a.text += ' '
        a.text += node.text ?? ''
        a.to = Math.max(a.to, end)
      } else {
        map.set(id, { id, from: pos, to: end, text: node.text ?? '' })
      }
    }
  })
  return [...map.values()].sort((a, b) => a.from - b.from)
}

/** Ids of the comments whose anchors cover document position `pos`. */
export function commentsAt(doc: PMNode, pos: number): string[] {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)))
  const marks = [...($pos.nodeAfter?.marks ?? []), ...($pos.nodeBefore?.marks ?? [])]
  return [...new Set(marks.filter((m) => m.type.name === 'comment' && m.attrs.id).map((m) => String(m.attrs.id)))]
}

export function newCommentId(): string {
  const b = new Uint8Array(6)
  crypto.getRandomValues(b)
  return 'c' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}
