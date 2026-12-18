/**
 * Project search: finding a word or phrase in the text of every scene.
 * Used by the main process (search the whole project) and by the editor (highlight the matches).
 */

export interface SearchOptions {
  matchCase?: boolean
  wholeWord?: boolean
}

export interface SearchSnippet {
  /** Which match in the scene this is (0 = first), so the editor can jump to it. */
  n: number
  before: string
  match: string
  after: string
}

export interface SearchHit {
  id: string
  title: string
  /** 'manuscript', 'scraps' or 'trash' */
  area: 'manuscript' | 'scraps' | 'trash'
  /** Matches in the text. */
  count: number
  /** The title itself matches. */
  inTitle: boolean
  snippets: SearchSnippet[]
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Treats ’ and ' (and “” and ") as the same, so typing a plain quote finds curly ones too. */
const QUOTES: Record<string, string> = { "'": "['’‘]", '’': "['’‘]", '‘': "['’‘]", '"': '["“”«»]', '“': '["“”«»]', '”': '["“”«»]' }

/** A regular expression for the query, or null if there is nothing to look for. */
export function searchRegex(query: string, opts: SearchOptions = {}): RegExp | null {
  const q = query.trim().replace(/\s+/g, ' ')
  if (!q) return null
  let src = ''
  for (const ch of q) src += QUOTES[ch] ?? (ch === ' ' ? '\\s+' : escapeRe(ch))
  // \p{L}\p{N}: whole words in any script (Cyrillic too), unlike \b.
  if (opts.wholeWord) src = `(?<![\\p{L}\\p{N}])${src}(?![\\p{L}\\p{N}])`
  return new RegExp(src, opts.matchCase ? 'gu' : 'giu')
}

/** Every match in `text`: [start, end) offsets. */
export function findAll(text: string, re: RegExp | null, limit = 10_000): [number, number][] {
  if (!re) return []
  const out: [number, number][] = []
  re.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) && out.length < limit) {
    if (m[0].length === 0) {
      re.lastIndex++
      continue
    }
    out.push([m.index, m.index + m[0].length])
  }
  return out
}

const CONTEXT = 48

/** A bit of text around each match, cut at word boundaries, on one line. */
export function snippets(text: string, matches: [number, number][], max = 6): SearchSnippet[] {
  return matches.slice(0, max).map(([s, e], n) => {
    let a = Math.max(0, s - CONTEXT)
    let b = Math.min(text.length, e + CONTEXT)
    if (a > 0) a = text.indexOf(' ', a) + 1 || a
    if (b < text.length) b = text.lastIndexOf(' ', b) > e ? text.lastIndexOf(' ', b) : b
    const flat = (t: string): string => t.replace(/\s*\n\s*/g, ' ¶ ')
    return {
      n,
      before: (a > 0 ? '…' : '') + flat(text.slice(a, s)),
      match: flat(text.slice(s, e)),
      after: flat(text.slice(e, b)) + (b < text.length ? '…' : '')
    }
  })
}

/** Searches the given items (already in binder order). */
export function searchTexts(
  items: { id: string; title: string; area: 'manuscript' | 'scraps' | 'trash'; text: string }[],
  query: string,
  opts: SearchOptions = {}
): SearchHit[] {
  const re = searchRegex(query, opts)
  if (!re) return []
  const hits: SearchHit[] = []
  for (const it of items) {
    const m = findAll(it.text, re)
    const inTitle = findAll(it.title, re, 1).length > 0
    if (!m.length && !inTitle) continue
    hits.push({ id: it.id, title: it.title, area: it.area, count: m.length, inTitle, snippets: snippets(it.text, m) })
  }
  return hits
}
