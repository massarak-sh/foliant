import type { RichNode } from '../types'
import type { Manuscript, ResolvedLook } from './compile'

/**
 * Plain text (.txt). One paragraph per line, a blank line around titles and scene separators.
 * UTF-8 with a byte-order mark and Windows line endings, so Notepad, Word and e-readers all read
 * Cyrillic and other non-Latin text correctly. Formatting (italics etc.) can't be kept in plain text.
 */

function inline(nodes: RichNode[] | undefined): string {
  let s = ''
  for (const n of nodes ?? []) {
    if (n.type === 'text') s += n.text ?? ''
    else if (n.type === 'hardBreak') s += '\n'
    else if (n.content) s += inline(n.content)
  }
  return s
}

function blocks(nodes: RichNode[], sep: string, indent = ''): string[] {
  const out: string[] = []
  for (const n of nodes) {
    switch (n.type) {
      case 'paragraph':
        out.push(...inline(n.content).split('\n').map((l) => indent + l))
        break
      case 'heading':
        out.push('', indent + inline(n.content), '')
        break
      case 'blockquote':
        out.push(...blocks(n.content ?? [], sep, indent + '    '))
        break
      case 'bulletList':
      case 'orderedList':
        ;(n.content ?? []).forEach((li, i) => {
          const mark = n.type === 'bulletList' ? '•' : `${i + 1}.`
          const [first = '', ...rest] = blocks(li.content ?? [], sep, '')
          out.push(`${indent}${mark} ${first}`, ...rest.map((l) => `${indent}   ${l}`))
        })
        break
      case 'horizontalRule':
        out.push('', sep, '')
        break
      default:
        if (n.content) out.push(...blocks(n.content, sep, indent))
    }
  }
  return out
}

export function toTxt(ms: Manuscript, look: ResolvedLook, opts: { titlePage: boolean }): string {
  const lines: string[] = []
  if (opts.titlePage) {
    lines.push(ms.title)
    if (ms.author) lines.push(ms.author)
    lines.push('', '')
  }
  for (const u of ms.units) {
    if (u.t === 'part') lines.push('', '', u.title.toUpperCase(), '', '')
    else if (u.t === 'chapter') lines.push('', '', u.title, '')
    else if (u.t === 'sceneTitle') lines.push('', u.title, '')
    else if (u.t === 'separator') lines.push('', look.separator, '')
    else if (u.t === 'text') lines.push(...blocks(u.nodes, look.separator))
  }
  // No more than one empty line in a row (two before chapters), none at the start or end.
  const text = lines
    .map((l) => l.replace(/\s+$/, ''))
    .join('\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .replace(/^\n+|\n+$/g, '')
  return '﻿' + text.replace(/\n/g, '\r\n') + '\r\n'
}
