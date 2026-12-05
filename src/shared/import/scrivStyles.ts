import type { RichNode } from '../types'

/**
 * Scrivener 3 marks styled text with plain-text tags inside the RTF:
 *   <$Scr_Ps::0>…<!$Scr_Ps::0>   paragraph style no. 0 of this document (content.styles lists their ids)
 *   <$Scr_Cs::1>…<!$Scr_Cs::1>   character style
 *   <$Scr_H::2>…<!$Scr_H::2>     heading level 2
 * This turns headings, block quotes and centred styles into Foliant's own and removes every tag.
 */

const TAG = /<!?\$Scr_(Ps|Cs|H)::(\d+)>/g

type Kind = { heading?: number; quote?: boolean; center?: boolean }

function kindOfStyle(name: string | undefined): Kind {
  if (!name) return {}
  const n = name.toLowerCase()
  const h = /^heading\s*(\d)/.exec(n)
  if (h) return { heading: Math.min(3, Math.max(1, Number(h[1]))) }
  if (n === 'title') return { heading: 1 }
  if (n === 'subtitle') return { heading: 2 }
  if (n.includes('block quote') || n === 'quote') return { quote: true }
  if (n.includes('centered') || n.includes('centred')) return { center: true }
  return {}
}

function textOf(n: RichNode): string {
  return (n.content ?? []).map((c) => c.text ?? '').join('')
}

/** `styleNames[i]` is the name of paragraph/character style no. i of this document. */
export function applyScrivenerStyles(nodes: RichNode[], styleNames: (string | undefined)[]): RichNode[] {
  const out: RichNode[] = []
  // Paragraph styles and headings may open in one paragraph and close in a later one.
  const openPs = new Set<number>()
  const openH = new Set<number>()
  let quote: RichNode | null = null

  for (const node of nodes) {
    if (node.type !== 'paragraph') {
      quote = null
      out.push(node)
      continue
    }
    const raw = textOf(node)
    const hasTags = raw.includes('$Scr_')
    let kind: Kind = {}
    if (hasTags || openPs.size || openH.size) {
      const usedPs = new Set(openPs)
      const usedH = new Set(openH)
      for (const m of raw.matchAll(TAG)) {
        const closing = m[0][1] === '!'
        const num = Number(m[2])
        const set = m[1] === 'Ps' ? openPs : m[1] === 'H' ? openH : null
        if (!set) continue
        if (closing) set.delete(num)
        else {
          set.add(num)
          ;(m[1] === 'Ps' ? usedPs : usedH).add(num)
        }
      }
      for (const n of usedPs) kind = { ...kindOfStyle(styleNames[n]), ...kind }
      const level = [...usedH][0]
      if (level) kind = { ...kind, heading: Math.min(3, Math.max(1, level)) }
    }
    let para: RichNode = node
    if (hasTags) {
      const content = (node.content ?? [])
        .map((c) => (c.type === 'text' && c.text ? { ...c, text: c.text.replace(TAG, '') } : c))
        .filter((c) => c.type !== 'text' || c.text)
      para = { ...node, ...(content.length ? { content } : { content: undefined }) }
      if (!para.content) delete para.content
    }
    if (kind.heading) {
      quote = null
      out.push({ type: 'heading', attrs: { level: kind.heading, ...(para.attrs ?? {}) }, ...(para.content ? { content: para.content } : {}) })
    } else if (kind.quote) {
      if (!quote) {
        quote = { type: 'blockquote', content: [] }
        out.push(quote)
      }
      quote.content!.push(para)
    } else {
      quote = null
      if (kind.center) para = { ...para, attrs: { ...(para.attrs ?? {}), textAlign: 'center' } }
      out.push(para)
    }
  }
  return out
}
