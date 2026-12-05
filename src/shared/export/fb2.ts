import type { RichNode } from '../types'
import type { ChapterGroup, Manuscript, ResolvedLook, Unit } from './compile'
import { groupChapters } from './compile'
import { esc } from './html'

/** FictionBook 2 (the e-book format common in Russian-speaking countries). */

const FB2_MARKS: Record<string, string> = { bold: 'strong', italic: 'emphasis', strike: 'strikethrough' }

/** Inline content. FB2 has no line breaks inside a paragraph, so a hard break starts a new <p>. */
function inlineParts(nodes: RichNode[] | undefined): string[] {
  const parts: string[] = ['']
  for (const n of nodes ?? []) {
    if (n.type === 'hardBreak') parts.push('')
    else if (n.type === 'text') {
      let s = esc(n.text ?? '')
      for (const m of n.marks ?? []) {
        const tag = FB2_MARKS[m.type]
        if (tag) s = `<${tag}>${s}</${tag}>`
      }
      parts[parts.length - 1] += s
    } else if (n.content) {
      const inner = inlineParts(n.content)
      parts[parts.length - 1] += inner[0]
      parts.push(...inner.slice(1))
    }
  }
  return parts
}

const paras = (nodes: RichNode[] | undefined): string =>
  inlineParts(nodes)
    .map((p) => (p.trim() ? `<p>${p}</p>` : '<empty-line/>'))
    .join('\n')

function blocks(nodes: RichNode[], sep: string): string {
  let out = ''
  for (const n of nodes) {
    switch (n.type) {
      case 'paragraph':
        out += paras(n.content) + '\n'
        break
      case 'heading':
        out += `<subtitle>${inlineParts(n.content).join(' ')}</subtitle>\n`
        break
      case 'blockquote':
        out += `<cite>\n${blocks(n.content ?? [], sep) || '<p/>'}</cite>\n`
        break
      case 'bulletList':
      case 'orderedList':
        ;(n.content ?? []).forEach((li, i) => {
          const mark = n.type === 'bulletList' ? '•' : `${i + 1}.`
          const inner = (li.content ?? []).map((c) => inlineParts(c.content).join(' ')).join(' ')
          out += `<p>${mark} ${inner}</p>\n`
        })
        break
      case 'horizontalRule':
        out += `<subtitle>${esc(sep)}</subtitle>\n`
        break
      default:
        if (n.content) out += blocks(n.content, sep)
    }
  }
  return out
}

function unitsXml(units: Unit[], look: ResolvedLook): string {
  let out = ''
  for (const u of units) {
    if (u.t === 'sceneTitle') out += `<subtitle>${esc(u.title)}</subtitle>\n`
    else if (u.t === 'separator') out += `<subtitle>${esc(look.separator)}</subtitle>\n`
    else if (u.t === 'text') out += blocks(u.nodes, look.separator)
  }
  return out
}

function section(g: ChapterGroup, look: ResolvedLook): string {
  const title = g.title.trim() ? `<title><p>${esc(g.title)}</p></title>\n` : ''
  const own = unitsXml(g.units, look)
  if (g.children.length) {
    // A section holds either sub-sections or paragraphs, never both: a part's own text gets a section of its own.
    const lead = own ? `<section>\n${own}</section>\n` : ''
    return `<section>\n${title}${lead}${g.children.map((c) => section(c, look)).join('')}</section>\n`
  }
  return `<section>\n${title}${own || '<empty-line/>\n'}</section>\n`
}

export function toFb2(ms: Manuscript, look: ResolvedLook, opts: { id: string; date: Date; titlePage: boolean }): string {
  const names = ms.author.split(/\s+/).filter(Boolean)
  const author =
    names.length >= 2
      ? `<first-name>${esc(names[0])}</first-name>${names.length > 2 ? `<middle-name>${esc(names.slice(1, -1).join(' '))}</middle-name>` : ''}<last-name>${esc(names[names.length - 1])}</last-name>`
      : `<nickname>${esc(names[0] ?? 'Unknown')}</nickname>`
  const day = opts.date.toISOString().slice(0, 10)
  const groups = groupChapters(ms.units)
  const bodyTitle = opts.titlePage ? `<title><p>${esc(ms.title)}</p>${ms.author ? `<p>${esc(ms.author)}</p>` : ''}</title>\n` : ''
  return `<?xml version="1.0" encoding="UTF-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
<description>
<title-info>
<genre>prose</genre>
<author>${author}</author>
<book-title>${esc(ms.title)}</book-title>
<lang>${esc(ms.lang)}</lang>
</title-info>
<document-info>
<author>${author}</author>
<program-used>Foliant</program-used>
<date value="${day}">${day}</date>
<id>${esc(opts.id)}</id>
<version>1.0</version>
</document-info>
</description>
<body>
${bodyTitle}${groups.length ? groups.map((g) => section(g, look)).join('') : '<section><empty-line/></section>\n'}</body>
</FictionBook>
`
}
