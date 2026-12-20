import { describe, expect, it, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'
import { ProjectStore } from '../../src/main/storage/project'
import { addItem, makeItem } from '../../src/shared/binder'
import { compile, groupChapters, resolveLook, roundedWords, exportFileName } from '../../src/shared/export/compile'
import { a5Look, printHtml } from '../../src/shared/export/html'
import { toFb2 } from '../../src/shared/export/fb2'
import { toEpub } from '../../src/shared/export/epub'
import { toTxt } from '../../src/shared/export/txt'
import { renderExport, runExport } from '../../src/main/export/render'
import { DEFAULT_EXPORT_PREFS, type ExportPrefs, type RichDoc } from '../../src/shared/types'

const para = (...texts: string[]): RichDoc => ({
  type: 'doc',
  content: texts.map((t) => ({ type: 'paragraph', content: t ? [{ type: 'text', text: t }] : [] }))
})

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'foliant-p4-'))
})

/** Part 1 > Chapter 1 > Scene 1, Scene 2 ; Chapter 2 > Scene 3 */
async function book(): Promise<{ s: ProjectStore; ids: Record<string, string> }> {
  const s = await ProjectStore.create(dir, 'The Long Winter', 'Ksenia Example')
  const ch1 = s.binder.manuscript[0]
  const sc1 = ch1.children[0]
  let b = s.binder
  const part = makeItem('part', 'Part One')
  const sc2 = makeItem('scene', 'Morning')
  const ch2 = makeItem('chapter', 'Thaw')
  const sc3 = makeItem('scene', 'River')
  b = addItem(b, sc2, { insideId: ch1.id })
  b = addItem(b, ch2, { area: 'manuscript' })
  b = addItem(b, sc3, { insideId: ch2.id })
  b = addItem(b, part, { area: 'manuscript' })
  // move part to the front and put both chapters inside it
  b.manuscript = [{ ...b.manuscript[2], children: [b.manuscript[0], b.manuscript[1]] }]
  await s.saveBinder(b)
  await s.saveDoc(sc1.id, {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Snow came ' }, { type: 'text', text: 'early', marks: [{ type: 'italic' }, { type: 'comment', attrs: { id: 'c1' } }] }, { type: 'text', text: ' & stayed.' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Mara watched.' }] }
    ]
  })
  await s.saveDoc(sc2.id, para('Morning was grey.'))
  await s.saveDoc(sc3.id, para('Ледоход начался.', 'Second <line>.'))
  return { s, ids: { part: part.id, ch1: ch1.id, sc1: sc1.id, sc2: sc2.id, ch2: ch2.id, sc3: sc3.id } }
}

const all = (ids: Record<string, string>): string[] => Object.values(ids)
const P = (patch: Partial<ExportPrefs> = {}): ExportPrefs => ({ ...DEFAULT_EXPORT_PREFS, ...patch })

describe('compile', () => {
  it('turns the binder into parts, chapters, separators and text, dropping comments', async () => {
    const { s, ids } = await book()
    const docs: Record<string, RichDoc> = {}
    for (const id of all(ids)) docs[id] = (await s.loadDoc(id)).content
    const ms = compile(s.manifest, s.binder.manuscript, new Set(all(ids)), docs, P())
    expect(ms.units.map((u) => u.t)).toEqual(['part', 'chapter', 'text', 'separator', 'text', 'chapter', 'text'])
    expect(ms.author).toBe('Ksenia Example')
    expect(ms.words).toBe(13)
    const first = ms.units[2] as { nodes: RichDoc['content'] }
    expect(first.nodes!.length).toBe(2) // leading empty paragraph trimmed
    expect(JSON.stringify(first.nodes)).not.toContain('comment')
    expect(JSON.stringify(first.nodes)).toContain('italic')
    expect(ms.lang).toBe('en')
  })

  it('exports only the chosen scenes, with scene titles when asked', async () => {
    const { s, ids } = await book()
    const docs: Record<string, RichDoc> = {}
    for (const id of all(ids)) docs[id] = (await s.loadDoc(id)).content
    const ms = compile(s.manifest, s.binder.manuscript, new Set([ids.sc2, ids.sc3]), docs, P({ sceneTitles: true }))
    expect(ms.units).toEqual([
      { t: 'sceneTitle', title: 'Morning' },
      expect.objectContaining({ t: 'text' }),
      { t: 'sceneTitle', title: 'River' },
      expect.objectContaining({ t: 'text' })
    ])
    expect(groupChapters(ms.units)).toHaveLength(1)
  })

  it('Standard Manuscript Format uses 1-inch margins, double spacing and a running header', async () => {
    const { s } = await book()
    const look = resolveLook(s.manifest, P({ look: 'smf' }), 'Ksenia Example')
    expect(look.page.marginLeftMm).toBeCloseTo(25.4)
    expect(look.text.lineSpacing).toBe(2)
    expect(look.text.fontFamily).toBe('Times New Roman')
    expect(look.header).toBe('Example / THE LONG WINTER / ')
    expect(look.separator).toBe('#')
    expect(resolveLook(s.manifest, P(), '').text.fontFamily).toBe('EB Garamond')
    expect(roundedWords(84_612)).toBe('about 85,000 words')
    expect(roundedWords(3_449)).toBe('about 3,400 words')
    expect(exportFileName('A: "Tale"?', 'pdf')).toBe('A Tale.pdf')
  })
})

describe('format writers', () => {
  it('PDF html carries the project font, size, spacing and page size', async () => {
    const { s, ids } = await book()
    const docs: Record<string, RichDoc> = {}
    for (const id of all(ids)) docs[id] = (await s.loadDoc(id)).content
    const ms = compile(s.manifest, s.binder.manuscript, new Set(all(ids)), docs, P())
    const { css, body } = printHtml(ms, resolveLook(s.manifest, P(), ms.author), P())
    expect(css).toContain('size: 210mm 297mm')
    expect(css).toContain('"EB Garamond"')
    expect(css).toContain('font-size: 12pt')
    expect(css).toMatch(/line-height: 1\.32/)
    expect(body).toContain('<em>early</em> &amp; stayed.')
    expect(body).toContain('<p class="scene-break">* * *</p>')
    expect(body).toContain('class="title-page"')
  })

  it('two A5 pages on A4: landscape sheet split into two A5 columns, new pages become new halves', async () => {
    const { s, ids } = await book()
    const docs: Record<string, RichDoc> = {}
    for (const id of all(ids)) docs[id] = (await s.loadDoc(id)).content
    const prefs = P({ layout: 'twoA5' })
    const ms = compile(s.manifest, s.binder.manuscript, new Set(all(ids)), docs, prefs)
    const look = resolveLook(s.manifest, prefs, ms.author)
    const { css } = printHtml(ms, look, prefs)
    expect(css).toContain('size: 297mm 210mm')
    expect(css).toMatch(/\.book \{ columns: 2;/)
    expect(css).not.toMatch(/break-(before|after): page/)
    expect(css).toContain('break-before: column')
    expect(css).toContain('counter(page, foliant-prev)')
    // Margins shrink with the page (A4 → A5), but the text keeps its size.
    expect(a5Look(look).page.marginLeftMm).toBeLessThan(look.page.marginLeftMm)
    expect(css).toContain('font-size: 12pt')
    // The normal layout is unchanged.
    expect(printHtml(ms, look, P()).css).not.toContain('columns: 2')
  })

  it('FB2 is well-formed and nests chapters inside parts', async () => {
    const { s, ids } = await book()
    const docs: Record<string, RichDoc> = {}
    for (const id of all(ids)) docs[id] = (await s.loadDoc(id)).content
    const ms = compile(s.manifest, s.binder.manuscript, new Set(all(ids)), docs, P())
    const xml = toFb2(ms, resolveLook(s.manifest, P(), ms.author), { id: 'x', date: new Date('2026-12-05'), titlePage: true })
    expect(xml).toContain('<first-name>Ksenia</first-name><last-name>Example</last-name>')
    expect(xml).toContain('<section>\n<title><p>Part One</p></title>\n<section>\n<title><p>Chapter 1</p></title>')
    expect(xml).toContain('<emphasis>early</emphasis>')
    expect(xml).toContain('Second &lt;line&gt;.')
    // balanced sections
    expect((xml.match(/<section>/g) ?? []).length).toBe((xml.match(/<\/section>/g) ?? []).length)
  })

  it('plain text: one paragraph per line, titles and separators set apart, BOM and CRLF', async () => {
    const { s, ids } = await book()
    const docs: Record<string, RichDoc> = {}
    for (const id of all(ids)) docs[id] = (await s.loadDoc(id)).content
    const ms = compile(s.manifest, s.binder.manuscript, new Set(all(ids)), docs, P())
    const txt = toTxt(ms, resolveLook(s.manifest, P(), ms.author), { titlePage: true })
    expect(txt.startsWith('\uFEFFThe Long Winter\r\n')).toBe(true)
    expect(txt.endsWith('\r\n')).toBe(true)
    expect(txt).not.toMatch(/(^|[^\r])\n/) // only Windows line endings
    const plain = txt.slice(1).replace(/\r\n/g, '\n')
    expect(plain).toContain('PART ONE\n\n\nChapter 1\n\n')
    expect(plain).toContain('Second <line>.') // no escaping, no markup
    expect(plain).not.toMatch(/\n{4,}/)
  })

  it('EPUB has the mimetype first and stored, a nav, and one file per chapter', async () => {
    const { s, ids } = await book()
    const docs: Record<string, RichDoc> = {}
    for (const id of all(ids)) docs[id] = (await s.loadDoc(id)).content
    const ms = compile(s.manifest, s.binder.manuscript, new Set(all(ids)), docs, P())
    const zip = toEpub(ms, resolveLook(s.manifest, P(), ms.author), { id: 'abc', date: new Date(), titlePage: true })
    // bytes 30.. hold the first file name; method 0 = stored
    expect(strFromU8(zip.slice(30, 38))).toBe('mimetype')
    expect(zip[8]).toBe(0)
    const files = unzipSync(zip)
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['OEBPS/content.opf', 'OEBPS/nav.xhtml', 'OEBPS/toc.ncx', 'OEBPS/ch001.xhtml', 'OEBPS/ch002.xhtml', 'OEBPS/ch003.xhtml', 'OEBPS/title.xhtml']))
    const nav = strFromU8(files['OEBPS/nav.xhtml'])
    expect(nav).toMatch(/Part One<\/a><ol>\n<li><a href="ch002.xhtml">Chapter 1/)
    expect(strFromU8(files['OEBPS/ch003.xhtml'])).toContain('Ледоход')
  })

  it('DOCX is a valid Word package with the text, styles, and page settings', async () => {
    const { s, ids } = await book()
    for (const look of ['project', 'smf'] as const) {
      const { data, words } = await renderExport(s, { prefs: P({ format: 'docx', look }), ids: all(ids) }, async () => new Uint8Array())
      expect(words).toBe(13)
      const files = unzipSync(data)
      const xml = strFromU8(files['word/document.xml'])
      expect(xml).toContain('Ледоход начался.')
      expect(xml).toContain('<w:i/>')
      expect(xml).toContain('w:w="11906"') // A4 width in twips
      const styles = strFromU8(files['word/styles.xml'])
      if (look === 'project') {
        expect(styles).toContain('EB Garamond')
        expect(styles).toContain('w:line="264"') // 1.1 line spacing
      } else {
        expect(styles).toContain('Times New Roman')
        expect(styles).toContain('w:line="480"')
        expect(xml).toContain('about 100 words')
        const header = Object.keys(files).find((f) => /word\/header\d*\.xml/.test(f))!
        expect(strFromU8(files[header])).toContain('Example / THE LONG WINTER / ')
      }
    }
  })

  it('runExport writes the file atomically and reports the word count', async () => {
    const { s, ids } = await book()
    const out = path.join(dir, 'out', 'Book')
    await fs.mkdir(path.dirname(out))
    const r = await runExport(s, { prefs: P({ format: 'fb2' }), ids: all(ids), filePath: out }, async () => new Uint8Array(), async () => null)
    expect(r).toEqual({ ok: true, path: out + '.fb2', words: 13 })
    expect((await fs.readdir(path.dirname(out)))).toEqual(['Book.fb2'])
    const canceled = await runExport(s, { prefs: P(), ids: all(ids) }, async () => new Uint8Array(), async () => null)
    expect(canceled).toEqual({ ok: false, canceled: true })
  })
})
