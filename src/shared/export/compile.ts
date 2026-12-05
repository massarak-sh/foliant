import type { BinderItem, ExportPrefs, Manifest, PageSetup, RichDoc, RichNode, TextStyle } from '../types'
import { MANUSCRIPT_FORMAT } from '../types'
import { countWords, docToText } from '../text'

/**
 * Export, step 1: turn the binder + texts into a flat list of units that every format writer
 * understands. Format writers (DOCX, PDF/HTML, EPUB, FB2) only decide how each unit looks.
 *
 * How binder items become a book:
 *  - Part: its title on a page of its own, then its text and children.
 *  - Chapter / Folder: starts a new page with its title, then its text and children.
 *  - Section / Scene: its text. Between two scenes of the same chapter comes the scene separator
 *    ("* * *"), or the scene's title when scene titles are turned on.
 * Only checked items are printed, but the children of an unchecked item are still looked at.
 */

export type Unit =
  | { t: 'part'; title: string }
  | { t: 'chapter'; title: string }
  | { t: 'sceneTitle'; title: string }
  | { t: 'separator' }
  | { t: 'text'; nodes: RichNode[] }

export interface Manuscript {
  title: string
  author: string
  lang: string
  units: Unit[]
  words: number
}

export interface ResolvedLook {
  smf: boolean
  text: TextStyle
  page: PageSetup
  /** CSS line-height (Foliant's page view uses line spacing × 1.2). */
  cssLeading: number
  separator: string
  /** Standard Manuscript Format running header, without the page number ("Surname / Title / "). */
  header?: string
}

const isPart = (it: BinderItem): boolean => it.kind === 'part'
const isChapter = (it: BinderItem): boolean => it.kind === 'chapter' || it.kind === 'folder'

/** Marks that mean something only inside Foliant are dropped (comments, highlights). */
const KEEP_MARKS = new Set(['bold', 'italic', 'underline', 'strike'])

export function cleanNodes(nodes: RichNode[] | undefined): RichNode[] {
  const out: RichNode[] = []
  for (const n of nodes ?? []) {
    if (n.type === 'text') {
      if (!n.text) continue
      const marks = n.marks?.filter((m) => KEEP_MARKS.has(m.type))
      const prev = out[out.length - 1]
      const node: RichNode = { type: 'text', text: n.text, ...(marks && marks.length ? { marks } : {}) }
      // Merge neighbours with the same marks (removing comment marks often splits runs).
      if (prev && prev.type === 'text' && JSON.stringify(prev.marks ?? []) === JSON.stringify(node.marks ?? [])) {
        prev.text += n.text
      } else out.push(node)
      continue
    }
    out.push({ ...n, ...(n.content ? { content: cleanNodes(n.content) } : {}) })
  }
  return out
}

/** True if the doc has any visible content. */
function hasContent(nodes: RichNode[]): boolean {
  return nodes.some((n) => n.type === 'horizontalRule' || docToText({ type: 'doc', content: [n] }).trim().length > 0)
}

/** Drop empty paragraphs at the start and end of a text. */
function trimBlocks(nodes: RichNode[]): RichNode[] {
  const empty = (n: RichNode): boolean => n.type === 'paragraph' && !docToText({ type: 'doc', content: [n] }).trim()
  let a = 0
  let b = nodes.length
  while (a < b && empty(nodes[a])) a++
  while (b > a && empty(nodes[b - 1])) b--
  return nodes.slice(a, b)
}

export function compile(
  manifest: Manifest,
  items: BinderItem[],
  selected: Set<string>,
  docs: Record<string, RichDoc | undefined>,
  prefs: ExportPrefs
): Manuscript {
  const units: Unit[] = []
  let words = 0
  const exportLang = prefs.lang && prefs.lang !== 'primary' ? prefs.lang : null
  // In a translation, titles come from the item's translated title when there is one.
  const titleOf = (it: BinderItem): string => (exportLang ? it.titles?.[exportLang]?.trim() || it.title : it.title)
  // Whether the last thing printed in the current chapter was scene text (so a separator is needed).
  let afterText = false

  const emitText = (it: BinderItem): boolean => {
    const nodes = trimBlocks(cleanNodes(docs[it.id]?.content))
    if (!hasContent(nodes)) return false
    words += countWords(docToText({ type: 'doc', content: nodes }))
    units.push({ t: 'text', nodes })
    return true
  }

  const visit = (it: BinderItem): void => {
    if (selected.has(it.id)) {
      if (isPart(it)) {
        if (prefs.partTitles) units.push({ t: 'part', title: titleOf(it) })
        else units.push({ t: 'chapter', title: '' })
        afterText = emitText(it)
      } else if (isChapter(it)) {
        units.push({ t: 'chapter', title: prefs.chapterTitles ? titleOf(it) : '' })
        afterText = emitText(it)
      } else {
        const nodes = trimBlocks(cleanNodes(docs[it.id]?.content))
        const has = hasContent(nodes)
        if (prefs.sceneTitles && titleOf(it).trim()) {
          units.push({ t: 'sceneTitle', title: titleOf(it) })
        } else if (has && afterText) {
          units.push({ t: 'separator' })
        }
        if (has) {
          words += countWords(docToText({ type: 'doc', content: nodes }))
          units.push({ t: 'text', nodes })
          afterText = true
        }
      }
    }
    for (const c of it.children) visit(c)
  }
  for (const it of items) visit(it)

  // A chapter with no title and nothing before it doesn't need a page break.
  while (units[0]?.t === 'chapter' && !(units[0] as { title: string }).title && units.length > 1 && units[1].t === 'chapter') units.shift()

  // E-book metadata wants a real language code; translations' codes usually are one (en, pl…).
  const lang = exportLang && /^[a-z]{2,3}(-[A-Za-z0-9]+)?$/.test(exportLang) ? exportLang : guessLang(units)
  const langInfo = exportLang ? manifest.languages.find((l) => l.code === exportLang) : undefined
  return {
    title: langInfo?.title?.trim() || manifest.title,
    author: prefs.author.trim() || manifest.author?.trim() || '',
    lang,
    units,
    words
  }
}

/** The manuscript's language for e-book metadata: Cyrillic text → ru, otherwise en. */
export function guessLang(units: Unit[]): string {
  let cyr = 0
  let lat = 0
  for (const u of units) {
    if (u.t !== 'text') continue
    const s = docToText({ type: 'doc', content: u.nodes }).slice(0, 4000)
    cyr += (s.match(/[Ѐ-ӿ]/g) ?? []).length
    lat += (s.match(/[A-Za-z]/g) ?? []).length
    if (cyr + lat > 4000) break
  }
  return cyr > lat ? 'ru' : 'en'
}

export function resolveLook(manifest: Manifest, prefs: ExportPrefs, author: string): ResolvedLook {
  if (prefs.look === 'smf') {
    const inch = 25.4
    const surname = author.trim().split(/\s+/).pop() ?? ''
    const short = manifest.title.length > 40 ? manifest.title.split(/\s+/).slice(0, 4).join(' ') : manifest.title
    return {
      smf: true,
      text: { ...MANUSCRIPT_FORMAT, fontFamily: prefs.smfFont, firstLineIndentEm: 3 },
      page: { ...manifest.settings.page, marginTopMm: inch, marginBottomMm: inch, marginLeftMm: inch, marginRightMm: inch },
      cssLeading: 2,
      separator: '#',
      header: `${surname ? surname + ' / ' : ''}${short.toUpperCase()} / `
    }
  }
  const text = manifest.settings.text
  return {
    smf: false,
    text,
    page: manifest.settings.page,
    cssLeading: text.lineSpacing * 1.2,
    separator: prefs.separator.trim() || '* * *'
  }
}

/** "about 85,000 words" the way manuscripts state it: to the nearest 100, or 1,000 for long works. */
export function roundedWords(n: number): string {
  const step = n >= 20000 ? 1000 : 100
  const r = Math.max(step, Math.round(n / step) * step)
  return `about ${r.toLocaleString('en-US')} words`
}

/** Groups units into chapters (for e-books, which keep each chapter in its own file/section). */
export interface ChapterGroup {
  kind: 'part' | 'chapter' | 'front'
  title: string
  units: Unit[]
  /** For a part: the chapters inside it. */
  children: ChapterGroup[]
}

export function groupChapters(units: Unit[]): ChapterGroup[] {
  const top: ChapterGroup[] = []
  let part: ChapterGroup | null = null
  let cur: ChapterGroup | null = null
  for (const u of units) {
    if (u.t === 'part') {
      part = { kind: 'part', title: u.title, units: [], children: [] }
      top.push(part)
      cur = null
    } else if (u.t === 'chapter') {
      cur = { kind: 'chapter', title: u.title, units: [], children: [] }
      ;(part ? part.children : top).push(cur)
    } else {
      if (!cur) {
        if (part && part.children.length === 0) {
          part.units.push(u)
          continue
        }
        cur = { kind: 'front', title: '', units: [], children: [] }
        ;(part ? part.children : top).push(cur)
      }
      cur.units.push(u)
    }
  }
  return top
}

export function exportFileName(title: string, ext: string): string {
  const base = title.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '') || 'Manuscript'
  return `${base}.${ext}`
}
