/**
 * A very small XML reader, enough for Scrivener's project files (.scrivx, index.xml,
 * content.comments). It keeps elements, attributes and text (including CDATA). No DTDs, no
 * namespaces; anything it does not understand is skipped rather than thrown on.
 */

export interface XmlEl {
  name: string
  attrs: Record<string, string>
  children: XmlEl[]
  /** All text directly inside this element (CDATA included), entities decoded. */
  text: string
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m
    }
    return ENT[e] ?? m
  })
}

export function parseXml(src: string): XmlEl {
  const root: XmlEl = { name: '#root', attrs: {}, children: [], text: '' }
  const stack: XmlEl[] = [root]
  let i = 0
  const n = src.length
  while (i < n) {
    const lt = src.indexOf('<', i)
    const top = stack[stack.length - 1]
    if (lt < 0) {
      top.text += decodeEntities(src.slice(i))
      break
    }
    if (lt > i) top.text += decodeEntities(src.slice(i, lt))
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9)
      top.text += src.slice(lt + 9, end < 0 ? n : end)
      i = end < 0 ? n : end + 3
    } else if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4)
      i = end < 0 ? n : end + 3
    } else if (src[lt + 1] === '?' || src[lt + 1] === '!') {
      const end = src.indexOf('>', lt)
      i = end < 0 ? n : end + 1
    } else if (src[lt + 1] === '/') {
      const end = src.indexOf('>', lt)
      const name = src.slice(lt + 2, end < 0 ? n : end).trim()
      // Close up to the matching element (tolerates unclosed children).
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === name) {
          stack.length = k
          break
        }
      }
      i = end < 0 ? n : end + 1
    } else {
      // Start tag: find its end, honouring quoted attribute values.
      let j = lt + 1
      let quote = ''
      while (j < n) {
        const c = src[j]
        if (quote) {
          if (c === quote) quote = ''
        } else if (c === '"' || c === "'") quote = c
        else if (c === '>') break
        j++
      }
      let body = src.slice(lt + 1, j)
      const selfClosing = body.endsWith('/')
      if (selfClosing) body = body.slice(0, -1)
      const m = /^([^\s/>]+)/.exec(body)
      if (m) {
        const el: XmlEl = { name: m[1], attrs: {}, children: [], text: '' }
        const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g
        let a: RegExpExecArray | null
        const rest = body.slice(m[1].length)
        while ((a = re.exec(rest))) el.attrs[a[1]] = decodeEntities(a[3] ?? a[4] ?? '')
        top.children.push(el)
        if (!selfClosing) stack.push(el)
      }
      i = j + 1
    }
  }
  return root
}

/** First child element with this name. */
export function child(el: XmlEl | undefined, name: string): XmlEl | undefined {
  return el?.children.find((c) => c.name === name)
}

/** All child elements with this name. */
export function childrenNamed(el: XmlEl | undefined, name: string): XmlEl[] {
  return el ? el.children.filter((c) => c.name === name) : []
}

/** Text of a child element, trimmed ('' if missing). */
export function childText(el: XmlEl | undefined, name: string): string {
  return child(el, name)?.text.trim() ?? ''
}

/** Depth-first search for the first element with this name. */
export function find(el: XmlEl, name: string): XmlEl | undefined {
  for (const c of el.children) {
    if (c.name === name) return c
    const f = find(c, name)
    if (f) return f
  }
  return undefined
}
