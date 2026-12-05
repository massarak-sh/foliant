import type { RichNode } from '../types'

/**
 * RTF → Foliant text (ProseMirror JSON), written for the RTF that Scrivener saves.
 *
 * Kept: paragraphs, line breaks, bold, italic, underline, strikethrough, highlight, centred /
 * right / justified paragraphs, every character (Unicode \uN and code-page bytes such as
 * Windows-1251 Cyrillic). Scrivener's linked comments ({\field{\*\fldinst HYPERLINK
 * "scrivcmt://ID"}{\fldrslt text}}) become comment marks; inline annotations and RTF footnotes are
 * taken out of the text and returned separately so they can become comments.
 * Dropped: fonts, sizes, colours, pictures, tables (their text is kept), headers/footers.
 */

export interface RtfAnnotation {
  /** Id used in the comment mark that anchors it. */
  id: string
  text: string
  kind: 'annotation' | 'footnote'
}

export interface RtfResult {
  nodes: RichNode[]
  /** Scrivener comment ids found in the text (scrivcmt://ID), in order of appearance. */
  linkedComments: string[]
  annotations: RtfAnnotation[]
}

export interface RtfOptions {
  /** Turns a Scrivener comment id into the id used for Foliant's comment mark. */
  mapCommentId?: (scrivenerId: string) => string
  /** Makes an id for an inline annotation / footnote that becomes a comment. */
  newId?: () => string
}

type Mark = { type: string; attrs?: Record<string, unknown> }
type Run = { text: string; marks: Mark[] } | { br: true }

interface Field {
  inst: string
}

interface State {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  highlight: boolean
  align: string | null
  uc: number
  cp: number
  dest: 'normal' | 'skip' | 'fonttbl' | 'fldinst' | 'note'
  field: Field | null
  comment: string | null
  /** Index into `notes` while inside an annotation/footnote. */
  note: number
}

const SKIP_DESTS = new Set([
  'colortbl', 'stylesheet', 'info', 'pict', 'header', 'headerl', 'headerr', 'headerf', 'footer', 'footerl',
  'footerr', 'footerf', 'listtable', 'listoverridetable', 'revtbl', 'rsidtbl', 'xmlnstbl', 'generator',
  'themedata', 'colorschememapping', 'latentstyles', 'datastore', 'filetbl', 'object', 'nonshppict',
  'expandedcolortbl', 'mmathPr', 'pgdsctbl', 'background', 'userprops', 'private', 'bkmkstart', 'bkmkend',
  'shp', 'shpinst', 'shptxt', 'pntext', 'pntxtb', 'pntxta', 'listtext', 'fldtype', 'docvar', 'template',
  'keywords', 'title', 'author', 'operator', 'company', 'comment', 'doccomm', 'xe', 'tc', 'atnid', 'atnauthor',
  'annotation', 'atrfstart', 'atrfend', 'atnref', 'atndate'
])

const CHARSET_CP: Record<number, number> = {
  0: 1252, 1: 0, 2: 0, 77: 10000, 128: 932, 129: 949, 130: 1361, 134: 936, 136: 950, 161: 1253, 162: 1254,
  163: 1258, 177: 1255, 178: 1256, 186: 1257, 204: 1251, 222: 874, 238: 1250, 255: 437
}

const decoders = new Map<number, TextDecoder>()
function decoderFor(cp: number): TextDecoder {
  let d = decoders.get(cp)
  if (d) return d
  const label =
    cp === 10000 ? 'macintosh' : cp === 932 ? 'shift_jis' : cp === 936 ? 'gbk' : cp === 949 ? 'euc-kr' : cp === 950 ? 'big5'
      : cp === 437 || cp === 850 ? 'ibm866' /* closest available; rare */ : cp === 65001 ? 'utf-8' : `windows-${cp}`
  try {
    d = new TextDecoder(label)
  } catch {
    d = new TextDecoder('windows-1252')
  }
  decoders.set(cp, d)
  return d
}

const SYMBOLS: Record<string, string> = {
  emdash: '—', endash: '–', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”',
  bullet: '•', emspace: ' ', enspace: ' ', qmspace: ' ', zwj: '‍', zwnj: '‌'
}

/** `rtf` should be the file read as latin1 ("binary"), so bytes above 127 survive for decoding. */
export function rtfToNodes(rtf: string, opts: RtfOptions = {}): RtfResult {
  const mapId = opts.mapCommentId ?? ((id: string) => id)
  let seq = 0
  const newId = opts.newId ?? (() => `n${++seq}`)

  const out: RichNode[] = []
  const linkedComments: string[] = []
  const notes: { id: string; text: string; kind: RtfAnnotation['kind']; anchored: boolean }[] = []
  let runs: Run[] = []
  /** Notes waiting for text to anchor to (they came before any text in the paragraph). */
  let pendingNotes: number[] = []

  let defaultCp = 1252
  const fontCp = new Map<number, number>()
  let fontDef = -1

  let st: State = {
    bold: false, italic: false, underline: false, strike: false, highlight: false, align: null,
    uc: 1, cp: 1252, dest: 'normal', field: null, comment: null, note: -1
  }
  const stack: State[] = []
  /** The previous token was `\*` (an ignorable destination follows). */
  let starred = false
  /** First control word of the current group (to detect destinations). */
  let groupStart = false
  let skipChars = 0
  let bytes: number[] = []

  const marksNow = (): Mark[] => {
    const m: Mark[] = []
    if (st.bold) m.push({ type: 'bold' })
    if (st.italic) m.push({ type: 'italic' })
    if (st.underline) m.push({ type: 'underline' })
    if (st.strike) m.push({ type: 'strike' })
    if (st.highlight) m.push({ type: 'highlight' })
    if (st.comment) m.push({ type: 'comment', attrs: { id: st.comment } })
    return m
  }

  const anchorPending = (): void => {
    // Anchor waiting notes to the first word of the text that just arrived.
    if (!pendingNotes.length) return
    const r = runs[runs.length - 1]
    if (!r || 'br' in r) return
    const m = /^\s*\S+/.exec(r.text)
    if (!m) return
    const word = m[0]
    const rest = r.text.slice(word.length)
    const marks = [...r.marks, ...pendingNotes.map((i) => ({ type: 'comment', attrs: { id: notes[i].id } }))]
    for (const i of pendingNotes) notes[i].anchored = true
    pendingNotes = []
    runs.pop()
    runs.push({ text: word, marks })
    if (rest) runs.push({ text: rest, marks: r.marks })
  }

  const emitText = (text: string): void => {
    if (!text) return
    switch (st.dest) {
      case 'normal': {
        const last = runs[runs.length - 1]
        const marks = marksNow()
        if (last && !('br' in last) && sameMarks(last.marks, marks)) last.text += text
        else runs.push({ text, marks })
        anchorPending()
        break
      }
      case 'fldinst':
        if (st.field) st.field.inst += text
        break
      case 'note':
        if (st.note >= 0) notes[st.note].text += text
        break
      default:
        break
    }
  }

  const flushBytes = (): void => {
    if (!bytes.length) return
    const b = bytes
    bytes = []
    emitText(decoderFor(st.cp || defaultCp).decode(new Uint8Array(b)))
  }

  const endParagraph = (): void => {
    if (st.dest !== 'normal') {
      if (st.dest === 'note' && st.note >= 0) notes[st.note].text += '\n'
      return
    }
    const content: RichNode[] = []
    for (const r of runs) {
      if ('br' in r) content.push({ type: 'hardBreak' })
      else if (r.text) content.push({ type: 'text', text: r.text, ...(r.marks.length ? { marks: r.marks } : {}) })
    }
    // Leading tabs/spaces are how many people indent paragraphs in Scrivener; Foliant indents by style.
    const first = content[0]
    if (first?.type === 'text') {
      first.text = first.text!.replace(/^[\t ]+/, '')
      if (!first.text) content.shift()
    }
    const node: RichNode = { type: 'paragraph' }
    if (st.align && st.align !== 'left') node.attrs = { textAlign: st.align }
    if (content.length) node.content = content
    out.push(node)
    runs = []
  }

  const startNote = (kind: RtfAnnotation['kind']): void => {
    notes.push({ id: newId(), text: '', kind, anchored: false })
    st.note = notes.length - 1
    st.dest = 'note'
  }

  const endNote = (i: number): void => {
    // Anchor the note to the last word written before it, or (if none) to the next word.
    const note = notes[i]
    for (let k = runs.length - 1; k >= 0; k--) {
      const r = runs[k]
      if ('br' in r) break
      const m = /\S+\s*$/.exec(r.text)
      if (!m) continue
      const tail = r.text.slice(m.index)
      const word = tail.trimEnd()
      const after = tail.slice(word.length)
      const before = r.text.slice(0, m.index)
      const repl: Run[] = []
      if (before) repl.push({ text: before, marks: r.marks })
      repl.push({ text: word, marks: [...r.marks, { type: 'comment', attrs: { id: note.id } }] })
      if (after) repl.push({ text: after, marks: r.marks })
      runs.splice(k, 1, ...repl)
      note.anchored = true
      return
    }
    pendingNotes.push(i)
  }

  const controlWord = (word: string, param: number | null): void => {
    const isFirst = groupStart
    groupStart = false
    const wasStarred = starred
    starred = false

    if (skipChars > 0) {
      skipChars--
      return
    }
    // Destinations.
    if (st.dest === 'skip') return
    if (st.dest === 'fonttbl') {
      if (word === 'f' && param !== null) fontDef = param
      else if (word === 'fcharset' && param !== null && fontDef >= 0) {
        const cp = CHARSET_CP[param]
        if (cp) fontCp.set(fontDef, cp)
      } else if (word === 'cpg' && param !== null && fontDef >= 0) fontCp.set(fontDef, param)
      return
    }
    if (word === 'fonttbl') {
      flushBytes()
      st.dest = 'fonttbl'
      return
    }
    if (word === 'fldinst') {
      flushBytes()
      st.dest = 'fldinst'
      return
    }
    if (word === 'fldrslt') {
      flushBytes()
      st.dest = stack.some((s) => s.dest === 'note') || st.note >= 0 ? 'note' : 'normal'
      const m = st.field ? /scrivcmt:\/\/([^"\s\\}]+)/.exec(st.field.inst) : null
      if (m) {
        linkedComments.push(m[1])
        st.comment = mapId(m[1])
      }
      return
    }
    if (word === 'field') {
      st.field = { inst: '' }
      return
    }
    if (word.startsWith('Scrv_annot') || word === 'footnote' || word.startsWith('Scrv_fn')) {
      if (st.dest === 'normal' && isFirst) {
        flushBytes()
        startNote(word === 'footnote' || word.startsWith('Scrv_fn') ? 'footnote' : 'annotation')
      }
      return
    }
    if (SKIP_DESTS.has(word) || (wasStarred && isFirst)) {
      flushBytes()
      st.dest = 'skip'
      return
    }

    switch (word) {
      case 'par':
      case 'sect':
      case 'page':
        flushBytes()
        endParagraph()
        return
      case 'line':
        flushBytes()
        if (st.dest === 'normal') runs.push({ br: true })
        else emitText('\n')
        return
      case 'tab':
        flushBytes()
        emitText(runs.length ? ' ' : '\t')
        return
      case 'u': {
        flushBytes()
        if (param === null) return
        const code = param < 0 ? param + 65536 : param
        emitText(String.fromCharCode(code))
        skipChars = st.uc
        return
      }
      case 'uc':
        st.uc = param ?? 1
        return
      case 'ansicpg':
        if (param) {
          defaultCp = param
          st.cp = param
        }
        return
      case 'mac':
        defaultCp = st.cp = 10000
        return
      case 'pc':
        defaultCp = st.cp = 437
        return
      case 'pca':
        defaultCp = st.cp = 850
        return
      case 'f':
        flushBytes()
        st.cp = (param !== null ? fontCp.get(param) : undefined) ?? defaultCp
        return
      case 'b':
        flushBytes()
        st.bold = param !== 0
        return
      case 'i':
        flushBytes()
        st.italic = param !== 0
        return
      case 'ul':
      case 'uld':
      case 'uldb':
      case 'ulw':
        flushBytes()
        st.underline = param !== 0
        return
      case 'ulnone':
        flushBytes()
        st.underline = false
        return
      case 'strike':
      case 'striked':
        flushBytes()
        st.strike = param !== 0
        return
      case 'highlight':
        flushBytes()
        st.highlight = !!param
        return
      case 'plain':
        flushBytes()
        st.bold = st.italic = st.underline = st.strike = st.highlight = false
        return
      case 'pard':
        st.align = null
        return
      case 'ql':
        st.align = 'left'
        return
      case 'qc':
        st.align = 'center'
        return
      case 'qr':
        st.align = 'right'
        return
      case 'qj':
        st.align = 'justify'
        return
      default:
        if (SYMBOLS[word]) {
          flushBytes()
          emitText(SYMBOLS[word])
        }
    }
  }

  const n = rtf.length
  let i = 0
  while (i < n) {
    const c = rtf[i]
    if (c === '{') {
      flushBytes()
      stack.push(st)
      st = { ...st }
      groupStart = true
      skipChars = 0
      i++
      continue
    }
    if (c === '}') {
      flushBytes()
      const closing = st
      st = stack.pop() ?? st
      if (closing.dest === 'note' && closing.note >= 0 && st.note !== closing.note) {
        notes[closing.note].text = cleanNote(notes[closing.note].text)
        endNote(closing.note)
      }
      groupStart = false
      starred = false
      skipChars = 0
      i++
      continue
    }
    if (c === '\\') {
      const d = rtf[i + 1]
      if (d === undefined) break
      if (/[a-zA-Z]/.test(d)) {
        let j = i + 1
        while (j < n && /[a-zA-Z_]/.test(rtf[j])) j++
        const word = rtf.slice(i + 1, j)
        let param: number | null = null
        const m = /^-?\d+/.exec(rtf.slice(j, j + 12))
        if (m) {
          param = parseInt(m[0], 10)
          j += m[0].length
        }
        if (rtf[j] === ' ') j++
        // A control word inside \uN's fallback counts as one skipped character.
        controlWord(word, param)
        i = j
        continue
      }
      if (d === "'") {
        const hex = rtf.slice(i + 2, i + 4)
        i += 4
        groupStart = false
        if (skipChars > 0) {
          skipChars--
          continue
        }
        const b = parseInt(hex, 16)
        if (!Number.isNaN(b) && (st.dest === 'normal' || st.dest === 'note' || st.dest === 'fldinst')) bytes.push(b)
        continue
      }
      i += 2
      groupStart = false
      if (d === '*') {
        starred = true
        groupStart = true // the destination word that follows still counts as the group's first
        continue
      }
      if (skipChars > 0) {
        skipChars--
        continue
      }
      flushBytes()
      if (d === '\n' || d === '\r') endParagraph()
      else if (d === '~') emitText(' ')
      else if (d === '_') emitText('‑')
      else if (d === '-') {
        /* optional hyphen */
      } else if (d === '\\' || d === '{' || d === '}') emitText(d)
      continue
    }
    if (c === '\r' || c === '\n') {
      i++
      continue
    }
    groupStart = false
    if (skipChars > 0) {
      skipChars--
      i++
      continue
    }
    // Plain text run.
    let j = i
    while (j < n && rtf[j] !== '\\' && rtf[j] !== '{' && rtf[j] !== '}' && rtf[j] !== '\r' && rtf[j] !== '\n') j++
    const chunk = rtf.slice(i, j)
    if (st.dest === 'normal' || st.dest === 'note' || st.dest === 'fldinst') {
      // Bytes above 127 belong to the current code page.
      let plain = ''
      for (const ch of chunk) {
        const code = ch.charCodeAt(0)
        if (code > 127 && code < 256) {
          if (plain) {
            flushBytes()
            emitText(plain)
            plain = ''
          }
          bytes.push(code)
        } else {
          if (bytes.length) flushBytes()
          plain += ch
        }
      }
      if (plain) emitText(plain)
    }
    i = j
  }
  flushBytes()
  if (runs.length) endParagraph()
  // Drop empty paragraphs at the end.
  while (out.length && !out[out.length - 1].content) out.pop()

  // Notes that never found a word to sit on are added as their own paragraph.
  const leftovers = notes.filter((nt) => !nt.anchored && nt.text.trim())
  for (const nt of leftovers) {
    const label = nt.kind === 'footnote' ? 'Footnote' : 'Note'
    out.push({ type: 'paragraph', content: [{ type: 'text', text: label, marks: [{ type: 'comment', attrs: { id: nt.id } }] }] })
  }

  return {
    nodes: out,
    linkedComments,
    annotations: notes.filter((nt) => nt.text.trim()).map((nt) => ({ id: nt.id, text: nt.text.trim(), kind: nt.kind }))
  }
}

function sameMarks(a: Mark[], b: Mark[]): boolean {
  if (a.length !== b.length) return false
  return a.every((m, k) => m.type === b[k].type && (m.attrs?.id ?? null) === (b[k].attrs?.id ?? null))
}

/** Scrivener writes some annotation settings as text (e.g. `\text="…"`); keep only the words. */
function cleanNote(s: string): string {
  // `\text="…"` arrives as `="…"` once the control word is read: keep what is inside the quotes.
  const m = /"([\s\S]*)"/.exec(s)
  if (m && /=\s*"/.test(s)) return m[1].trim()
  return s.replace(/^\s*=\s*\{[^}]*\}\s*/, '').trim()
}

/** Plain text of an RTF (for comments, synopses written as RTF, etc.). */
export function rtfToPlainText(rtf: string): string {
  const r = rtfToNodes(rtf)
  return r.nodes
    .map((p) => (p.content ?? []).map((c) => (c.type === 'hardBreak' ? '\n' : c.text ?? '')).join(''))
    .join('\n')
    .trim()
}
