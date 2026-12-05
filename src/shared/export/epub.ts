import { strToU8, zipSync, type Zippable } from 'fflate'
import type { ChapterGroup, Manuscript, ResolvedLook } from './compile'
import { groupChapters } from './compile'
import { esc, textCss, unitsHtml } from './html'

/** EPUB 3 (with an EPUB 2 table of contents too, for older readers). Readers choose their own fonts and pages. */

interface Chapter {
  file: string
  title: string
  html: string
  /** Nested entries (chapters inside a part). */
  children: Chapter[]
}

const page = (title: string, lang: string, body: string): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${esc(lang)}" lang="${esc(lang)}">
<head><meta charset="UTF-8"/><title>${esc(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
<div class="book">
${body}</div>
</body>
</html>
`

export function toEpub(ms: Manuscript, look: ResolvedLook, opts: { id: string; date: Date; titlePage: boolean }): Uint8Array {
  const chapters: Chapter[] = []
  let n = 0
  const make = (g: ChapterGroup): Chapter => {
    n++
    const file = `ch${String(n).padStart(3, '0')}.xhtml`
    let body = ''
    if (g.kind === 'part') body += `<section class="f-part"><h1>${esc(g.title)}</h1></section>\n`
    else if (g.kind === 'chapter') body += `<h2 class="f-chapter${g.title ? '' : ' untitled'}">${esc(g.title)}</h2>\n`
    body += unitsHtml(g.units, look)
    const title = g.title.trim() || (g.kind === 'front' ? ms.title : `${n}`)
    const ch: Chapter = { file, title, html: page(title, ms.lang, body), children: [] }
    ch.children = g.children.map(make)
    return ch
  }
  for (const g of groupChapters(ms.units)) chapters.push(make(g))
  const flat: Chapter[] = []
  const flatten = (cs: Chapter[]): void => cs.forEach((c) => (flat.push(c), flatten(c.children)))
  flatten(chapters)

  const files: Zippable = {}
  const add = (p: string, s: string): void => {
    files[p] = [strToU8(s), { level: 9 }]
  }
  add('META-INF/container.xml', `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
`)
  add(
    'OEBPS/style.css',
    textCss(look, 'em') +
      `
body { margin: 0 4%; }
.book h2.f-chapter, .book section.f-part { page-break-before: always; }
.book section.f-part { page-break-after: always; }
.title-page { text-align: center; padding-top: 30%; }
.title-page h1 { font-weight: 400; font-size: 2em; margin: 0 0 .6em; }
.title-page p { text-indent: 0; font-size: 1.2em; }
`
  )
  if (opts.titlePage) {
    add('OEBPS/title.xhtml', page(ms.title, ms.lang, `<div class="title-page"><h1>${esc(ms.title)}</h1>${ms.author ? `<p>${esc(ms.author)}</p>` : ''}</div>\n`))
  }
  for (const c of flat) add(`OEBPS/${c.file}`, c.html)

  const navList = (cs: Chapter[]): string =>
    `<ol>\n${cs.map((c) => `<li><a href="${c.file}">${esc(c.title)}</a>${c.children.length ? navList(c.children) : ''}</li>\n`).join('')}</ol>\n`
  add(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${esc(ms.lang)}" lang="${esc(ms.lang)}">
<head><meta charset="UTF-8"/><title>${esc(ms.title)}</title></head>
<body>
<nav epub:type="toc" id="toc"><h1>${esc(ms.title)}</h1>
${navList(chapters)}</nav>
</body>
</html>
`
  )
  let order = 0
  const navPoints = (cs: Chapter[]): string =>
    cs
      .map(
        (c) =>
          `<navPoint id="np${++order}" playOrder="${order}"><navLabel><text>${esc(c.title)}</text></navLabel><content src="${c.file}"/>${navPoints(c.children)}</navPoint>\n`
      )
      .join('')
  const uid = `urn:foliant:${opts.id}`
  add(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="${esc(uid)}"/></head>
<docTitle><text>${esc(ms.title)}</text></docTitle>
<navMap>
${navPoints(chapters)}</navMap>
</ncx>
`
  )
  const modified = opts.date.toISOString().replace(/\.\d+Z$/, 'Z')
  const items = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    '<item id="css" href="style.css" media-type="text/css"/>',
    ...(opts.titlePage ? ['<item id="title" href="title.xhtml" media-type="application/xhtml+xml"/>'] : []),
    ...flat.map((c, i) => `<item id="c${i + 1}" href="${c.file}" media-type="application/xhtml+xml"/>`)
  ]
  const spine = [...(opts.titlePage ? ['<itemref idref="title"/>'] : []), ...flat.map((_, i) => `<itemref idref="c${i + 1}"/>`)]
  add(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="${esc(ms.lang)}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">${esc(uid)}</dc:identifier>
<dc:title>${esc(ms.title)}</dc:title>
${ms.author ? `<dc:creator>${esc(ms.author)}</dc:creator>\n` : ''}<dc:language>${esc(ms.lang)}</dc:language>
<meta property="dcterms:modified">${modified}</meta>
</metadata>
<manifest>
${items.join('\n')}
</manifest>
<spine toc="ncx">
${spine.join('\n')}
</spine>
</package>
`
  )
  // The "mimetype" file must come first and be stored uncompressed.
  return zipSync({ mimetype: [strToU8('application/epub+zip'), { level: 0 }], ...files })
}
