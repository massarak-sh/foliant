/**
 * Finds the spoken parts of a paragraph, so the editor can highlight dialogue.
 * Understands “…”, „…”, «…», "…", British ‘…’ / '…' (only when it clearly is speech, so
 * apostrophes don't count) and dialogue that starts with a dash (— Hello, — she said. — Come in.).
 */

const CLOSERS: Record<string, string> = { '“': '”', '„': '”“', '«': '»', '»': '«', '"': '"' }
const LETTER = /[\p{L}\p{N}]/u
/** Punctuation that ends a piece of speech just before the closing quote or the dash. */
const SPEECH_END = /[.,!?…:;—–-]/

/** [start, end) of each spoken part of one paragraph, quotes included. */
export function findDialogue(text: string): [number, number][] {
  const lead = /^\s*[—–]\s*(?=\S)/.exec(text)
  if (lead) return dashDialogue(text, lead[0].search(/\S/))
  const out: [number, number][] = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    const closers = CLOSERS[ch]
    if (closers) {
      let end = i + 1
      while (end < text.length && !closers.includes(text[end])) end++
      // No closing quote: speech that goes on in the next paragraph (or is still being typed).
      end = Math.min(text.length, end + 1)
      out.push([i, end])
      i = end
      continue
    }
    if ((ch === '‘' || ch === "'") && !LETTER.test(text[i - 1] ?? ' ')) {
      const end = singleEnd(text, i)
      if (end > 0) {
        out.push([i, end])
        i = end
        continue
      }
    }
    i++
  }
  return out
}

/** Where a single-quoted speech ends, or 0 if this isn't one (an apostrophe, a 'so-called' word). */
function singleEnd(text: string, start: number): number {
  for (let j = start + 1; j < text.length; j++) {
    const c = text[j]
    if ((c === '’' || c === "'") && SPEECH_END.test(text[j - 1]) && j - 1 > start && !LETTER.test(text[j + 1] ?? ' ')) return j + 1
  }
  return 0
}

/** Speech and narration take turns at each dash that follows punctuation. */
function dashDialogue(text: string, start: number): [number, number][] {
  const out: [number, number][] = []
  const re = /(?<=[.,!?…:;])\s+(?=[—–]\s)/gu
  let from = start
  let spoken = true
  for (const m of text.matchAll(re)) {
    if (spoken) out.push([from, m.index])
    from = m.index + m[0].length
    spoken = !spoken
  }
  if (spoken) out.push([from, text.trimEnd().length])
  return out
}
