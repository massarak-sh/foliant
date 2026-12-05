import { describe, expect, it, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { zipSync } from 'fflate'
import { rtfToNodes, rtfToPlainText } from '../../src/shared/import/rtf'
import { parseXml, childText, find } from '../../src/shared/import/xml'
import { readScrivener, scrivDate, unpackZip } from '../../src/main/import/scrivener'
import { ProjectStore } from '../../src/main/storage/project'
import { walk } from '../../src/shared/binder'
import { docToText } from '../../src/shared/text'
import { baseId, codeForName, docKey, keyLang } from '../../src/shared/translation'
import { compile } from '../../src/shared/export/compile'
import { buildManuscript } from '../../src/main/export/render'
import { DEFAULT_EXPORT_PREFS, type RichDoc, type RichNode } from '../../src/shared/types'

const FIXTURE = path.resolve(__dirname, '../fixtures/Sample.scriv')
const text = (nodes: RichNode[]): string => docToText({ type: 'doc', content: nodes })
const para = (...texts: string[]): RichDoc => ({
  type: 'doc',
  content: texts.map((t) => ({ type: 'paragraph', content: t ? [{ type: 'text', text: t }] : [] }))
})

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'foliant-p5-'))
})

describe('RTF reader', () => {
  it('keeps paragraphs, bold/italic/underline and alignment', () => {
    const r = rtfToNodes('{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\pard Plain {\\b bold} {\\i it} \\ul u\\ulnone .\\par\\pard\\qc Centre\\par}')
    expect(r.nodes).toHaveLength(2)
    expect(text(r.nodes)).toBe('Plain bold it u.\nCentre')
    const runs = r.nodes[0].content!
    expect(runs.find((n) => n.text === 'bold')?.marks).toEqual([{ type: 'bold' }])
    expect(runs.find((n) => n.text === 'it')?.marks).toEqual([{ type: 'italic' }])
    expect(runs.find((n) => n.text === 'u')?.marks).toEqual([{ type: 'underline' }])
    expect(r.nodes[1].attrs).toEqual({ textAlign: 'center' })
  })

  it('decodes Windows-1251 bytes and \\u escapes (with fallback characters skipped)', () => {
    const r = rtfToNodes("{\\rtf1\\ansi\\ansicpg1251{\\fonttbl{\\f0\\fcharset204 Times;}}\\f0 \\'cc\\'ee\\'f1\\'f2 \\u1084?\\u1086?\\u1089?\\u1090?\\par}")
    expect(text(r.nodes)).toBe('Мост мост')
  })

  it('reads symbols, line breaks and drops header destinations', () => {
    const r = rtfToNodes('{\\rtf1{\\info{\\title Secret}}{\\*\\generator Foo;}\\ldblquote Hi\\rdblquote \\emdash ok\\line next\\par}')
    expect(text(r.nodes)).toBe('“Hi”—ok\nnext')
    expect(r.nodes[0].content!.some((n) => n.type === 'hardBreak')).toBe(true)
  })

  it('turns Scrivener linked comments into comment marks', () => {
    const r = rtfToNodes('{\\rtf1 A {\\field{\\*\\fldinst{HYPERLINK "scrivcmt://X1"}}{\\fldrslt marked words}} end.\\par}', {
      mapCommentId: (id) => `c-${id}`
    })
    expect(r.linkedComments).toEqual(['X1'])
    const marked = r.nodes[0].content!.find((n) => n.text === 'marked words')
    expect(marked?.marks).toEqual([{ type: 'comment', attrs: { id: 'c-X1' } }])
    expect(text(r.nodes)).toBe('A marked words end.')
  })

  it('takes inline annotations out of the text and anchors them to the previous word', () => {
    const r = rtfToNodes('{\\rtf1 Some words{\\Scrv_annot \\color={0.5,0.5,0.5} \\text="check this" \\end_Scrv_annot} here.\\par}', { newId: () => 'a1' })
    expect(text(r.nodes)).toBe('Some words here.')
    expect(r.annotations).toEqual([{ id: 'a1', text: 'check this', kind: 'annotation' }])
    expect(r.nodes[0].content!.find((n) => n.text === 'words')?.marks).toEqual([{ type: 'comment', attrs: { id: 'a1' } }])
  })

  it('plain text helper', () => {
    expect(rtfToPlainText('{\\rtf1\\ansi Hello\\par World\\par}')).toBe('Hello\nWorld')
  })
})

describe('XML reader', () => {
  it('reads elements, attributes, entities and CDATA', () => {
    const x = parseXml('<?xml version="1.0"?><a k="1 &amp; 2"><b>Tom &amp; Jerry</b><c><![CDATA[<raw>]]></c><d/></a>')
    const a = find(x, 'a')!
    expect(a.attrs.k).toBe('1 & 2')
    expect(childText(a, 'b')).toBe('Tom & Jerry')
    expect(childText(a, 'c')).toBe('<raw>')
    expect(a.children.map((c) => c.name)).toEqual(['b', 'c', 'd'])
  })

  it('parses Scrivener dates', () => {
    expect(scrivDate('2024-01-02 10:00:00 +0100')).toBe('2024-01-02T09:00:00.000Z')
    expect(scrivDate('2024-01-02-09-00-00+0100')).toBe('2024-01-02T08:00:00.000Z')
  })
})

describe('Scrivener import', () => {
  it('reads the binder, text, notes, comments, snapshots and research', async () => {
    const plan = await readScrivener(FIXTURE)
    expect(plan.title).toBe('The Sample Novel')
    expect(plan.author).toBe('Ksenia Example')
    const [ch, epilogue, research] = plan.manuscript
    expect(ch).toMatchObject({ kind: 'chapter', title: 'Chapter One & More', status: 'First Draft' })
    expect(ch.children.map((c) => c.title)).toEqual(['The Bridge', 'Мост'])
    expect(ch.children[1].includeInExport).toBe(false)
    expect(epilogue).toMatchObject({ kind: 'scene', title: 'Epilogue' })
    expect(research).toMatchObject({ kind: 'folder', title: 'Research', includeInExport: false })
    expect(research.children[0].includeInExport).toBe(false)
    expect(plan.trash.map((t) => t.title)).toEqual(['Old opening'])
    expect(plan.report.skipped).toEqual(['Map of the town'])

    const bridge = ch.children[0]
    expect(bridge.synopsis).toBe('Mara crosses the bridge.')
    const bt = docToText(plan.docs.get(bridge.id))
    expect(bt).toContain('The rain had stopped by the time she reached the bridge')
    expect(bt).toContain('She said “no” — and meant it.')
    expect(bt).toContain('Café au lait.')
    expect(bt).not.toContain('check spelling')

    const comments = plan.comments.get(bridge.id)!
    expect(comments.map((c) => c.text).sort()).toEqual(['Too blunt? Maybe soften.', 'check spelling'])
    expect(comments.find((c) => c.text.startsWith('Too'))?.quote).toBe('meant it')

    expect(docToText(plan.notes.get(bridge.id))).toBe('Notes about the bridge scene.')
    expect(docToText(plan.docs.get(ch.children[1].id))).toBe('Мост был старый.\nЭто тоже.')
    const snaps = plan.snapshots.get(ch.children[1].id)!
    expect(snaps).toHaveLength(1)
    expect(snaps[0]).toMatchObject({ name: 'Before the rewrite', created: '2024-01-02T08:00:00.000Z' })
    expect(docToText(plan.projectNote)).toBe('Remember the theme: crossing over.')
  })

  it('writes a Foliant project that opens, with snapshots and comments in place', async () => {
    const plan = await readScrivener(FIXTURE)
    const s = await ProjectStore.importNew(dir, plan)
    expect(path.basename(s.root)).toBe('The Sample Novel.foliant')
    const items = [...walk(s.binder.manuscript)]
    const bridge = items.find((i) => i.title === 'The Bridge')!
    const most = items.find((i) => i.title === 'Мост')!
    expect((await s.loadDoc(bridge.id)).words).toBeGreaterThan(10)
    const snaps = await s.listSnapshots(most.id)
    expect(snaps).toHaveLength(1)
    expect(snaps[0]).toMatchObject({ name: 'Before the rewrite', reason: 'imported' })
    expect((await s.loadComments(bridge.id)).comments).toHaveLength(2)
    expect(docToText((await s.loadNote('project')).content)).toContain('crossing over')
    expect(s.binder.trash).toHaveLength(1)
    // Importing does not count as words written today.
    expect(Object.keys(s.stats.days)).toHaveLength(0)
    // The comment marks in the text point at the saved comments.
    const doc = await s.loadDoc(bridge.id)
    const ids = new Set<string>()
    const visit = (ns?: RichNode[]): void => ns?.forEach((n) => {
      n.marks?.forEach((m) => m.type === 'comment' && ids.add(String(m.attrs?.id)))
      visit(n.content)
    })
    visit(doc.content.content)
    expect([...ids].sort()).toEqual((await s.loadComments(bridge.id)).comments.map((c) => c.id).sort())
    await s.close()
  })

  it('imports from a Scrivener backup zip', async () => {
    const files: Record<string, Uint8Array> = {}
    const add = async (abs: string, rel: string): Promise<void> => {
      for (const e of await fs.readdir(abs, { withFileTypes: true })) {
        if (e.isDirectory()) await add(path.join(abs, e.name), `${rel}/${e.name}`)
        else files[`${rel}/${e.name}`] = new Uint8Array(await fs.readFile(path.join(abs, e.name)))
      }
    }
    await add(FIXTURE, 'Sample.scriv')
    const zip = path.join(dir, 'Sample.zip')
    await fs.writeFile(zip, zipSync(files))
    const unpacked = await unpackZip(zip)
    const plan = await readScrivener(unpacked)
    expect(plan.title).toBe('The Sample Novel')
    await fs.rm(unpacked, { recursive: true, force: true })
  })

  it('says clearly when the folder is not a Scrivener project', async () => {
    await expect(readScrivener(dir)).rejects.toThrow(/Scrivener project/)
  })
})

describe('language versions', () => {
  it('keys and codes', () => {
    expect(docKey('abc', 'en')).toBe('abc@en')
    expect(docKey('abc', 'primary')).toBe('abc')
    expect(baseId('abc@en')).toBe('abc')
    expect(keyLang('abc@en')).toBe('en')
    expect(keyLang('abc')).toBe('primary')
    expect(codeForName('English', [])).toBe('en')
    expect(codeForName('English', ['en'])).toBe('en2')
    expect(codeForName('Klingon', [])).toBe('klingon')
  })

  it('saves translations next to the original, with their own snapshots and counts', async () => {
    const s = await ProjectStore.create(dir, 'Book')
    const id = s.binder.manuscript[0].children[0].id
    await s.saveManifest({ ...s.manifest, languages: [...s.manifest.languages, { code: 'en', name: 'English' }] })
    await s.saveDoc(id, para('Мост был старый.'))
    const r = await s.saveDoc(docKey(id, 'en'), para('The bridge was old.'))
    expect(r.ok).toBe(true)
    expect(r.words).toBe(4)
    const file = JSON.parse(await fs.readFile(path.join(s.root, 'docs', `${id}@en.json`), 'utf8'))
    expect(file.lang).toBe('en')
    await s.createSnapshot(docKey(id, 'en'), 'first pass')
    expect(await s.listSnapshots(docKey(id, 'en'))).toHaveLength(1)
    expect(await s.listSnapshots(id)).toHaveLength(0)
    await s.close()

    const again = await ProjectStore.open(s.root)
    const st = again.snapshotOfState()
    expect(st.counts[`${id}@en`].words).toBe(4)
    expect(st.counts[id].words).toBe(3)
    expect(docToText((await again.loadDoc(docKey(id, 'en'))).content)).toBe('The bridge was old.')
    await again.close()
  })

  it('emptying the trash removes translations too', async () => {
    const s = await ProjectStore.create(dir, 'Book')
    const scene = s.binder.manuscript[0].children[0]
    await s.saveManifest({ ...s.manifest, languages: [...s.manifest.languages, { code: 'en', name: 'English' }] })
    await s.saveDoc(docKey(scene.id, 'en'), para('Hello'))
    const binder = structuredClone(s.binder)
    binder.trash.push(binder.manuscript[0].children.pop()!)
    await s.saveBinder(binder)
    await s.emptyTrash()
    await expect(fs.access(path.join(s.root, 'docs', `${scene.id}@en.json`))).rejects.toThrow()
    await s.close()
  })

  it('exports a translation with translated titles, falling back to the original', async () => {
    const s = await ProjectStore.create(dir, 'Книга')
    const ch = s.binder.manuscript[0]
    const sc1 = ch.children[0]
    const binder = structuredClone(s.binder)
    binder.manuscript[0].title = 'Глава 1'
    binder.manuscript[0].titles = { en: 'Chapter One' }
    const sc2 = { ...sc1, id: 'second', title: 'Two', children: [] }
    binder.manuscript[0].children.push(sc2)
    await s.saveBinder(binder)
    await s.saveManifest({
      ...s.manifest,
      languages: [{ code: 'primary', name: 'Russian' }, { code: 'en', name: 'English', title: 'The Book' }]
    })
    await s.saveDoc(sc1.id, para('Первая сцена.'))
    await s.saveDoc('second', para('Вторая сцена.'))
    await s.saveDoc(docKey(sc1.id, 'en'), para('First scene.'))
    const ids = [...walk(s.binder.manuscript)].map((i) => i.id)
    const { ms, untranslated } = await buildManuscript(s, { prefs: { ...DEFAULT_EXPORT_PREFS, lang: 'en' }, ids })
    expect(ms.title).toBe('The Book')
    expect(ms.lang).toBe('en')
    expect(untranslated).toBe(1)
    expect(ms.units[0]).toEqual({ t: 'chapter', title: 'Chapter One' })
    const all = ms.units.filter((u) => u.t === 'text').map((u) => text((u as { nodes: RichNode[] }).nodes))
    expect(all).toEqual(['First scene.', 'Вторая сцена.'])
    const orig = compile(s.manifest, s.binder.manuscript, new Set(ids), {}, DEFAULT_EXPORT_PREFS)
    expect(orig.title).toBe('Книга')
    expect(orig.units[0]).toEqual({ t: 'chapter', title: 'Глава 1' })
    await s.close()
  })
})

describe('Scrivener 3 style tags', () => {
  it('turns headings and block quotes into Foliant blocks and removes the tags', async () => {
    const { applyScrivenerStyles } = await import('../../src/shared/import/scrivStyles')
    const p = (t: string): RichNode => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })
    const out = applyScrivenerStyles(
      [p('<$Scr_Ps::0>NOVEL FORMAT<!$Scr_Ps::0>'), p('<$Scr_H::2>About<!$Scr_H::2>'), p('<$Scr_Ps::1>Quoted<!$Scr_Ps::1>'), p('Plain <$Scr_Cs::2>styled<!$Scr_Cs::2> text')],
      ['Title', 'Block Quote', 'Emphasis']
    )
    expect(out.map((n) => n.type)).toEqual(['heading', 'heading', 'blockquote', 'paragraph'])
    expect(out[0].attrs).toEqual({ level: 1 })
    expect(out[1].attrs).toEqual({ level: 2 })
    expect(text([out[0]])).toBe('NOVEL FORMAT')
    expect(text(out[2].content!)).toBe('Quoted')
    expect(text([out[3]])).toBe('Plain styled text')
  })
})
