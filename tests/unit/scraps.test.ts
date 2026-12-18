import { describe, expect, it, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ProjectStore } from '../../src/main/storage/project'
import { addItem, locate, makeItem, manuscriptWords, moveItem, moveToArea, moveToManuscriptEnd } from '../../src/shared/binder'
import type { RichDoc } from '../../src/shared/types'

const para = (t: string): RichDoc => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'foliant-scraps-'))
})

describe('scraps', () => {
  it('moves items to the scraps and back, keeping them out of the manuscript count', async () => {
    const s = await ProjectStore.create(dir, 'Book')
    const scene = s.binder.manuscript[0].children[0].id
    const r = await s.saveDoc(scene, para('one two three'))
    const counts = { [scene]: { words: r.words } }
    expect(manuscriptWords(s.binder, counts)).toBe(3)

    const b1 = moveToArea(s.binder, scene, 'scraps')
    expect(locate(b1, scene)?.area).toBe('scraps')
    expect(manuscriptWords(b1, counts)).toBe(0)

    // Same structure as the manuscript: folders hold scraps, and items drag in and out.
    const folder = makeItem('folder', 'Cut from ch. 3')
    const b2 = moveItem(addItem(b1, folder, { area: 'scraps' }), scene, folder.id, 'inside')
    expect(b2.scraps.map((i) => i.id)).toEqual([folder.id])
    expect(b2.scraps[0].children[0].id).toBe(scene)
    const b3 = moveToManuscriptEnd(b2, scene)
    expect(locate(b3, scene)?.area).toBe('manuscript')
    await s.saveBinder(b2)
    await s.close()

    const again = await ProjectStore.open(s.root)
    expect(locate(again.binder, scene)?.area).toBe('scraps')
    // Writing in a scrap does not count towards today's words or the manuscript total.
    const before = Object.values(again.stats.days)[0]
    const r2 = await again.saveDoc(scene, para('one two three four five six'))
    expect(r2.today).toMatchObject({ added: before.added, removed: before.removed, total: 0 })
    // Search finds text in the scraps, labelled as such.
    const hits = await again.search('five')
    expect(hits[0]).toMatchObject({ id: scene, area: 'scraps' })
  })

  it('gives older projects an empty Scraps area without touching anything else', async () => {
    const s = await ProjectStore.create(dir, 'Old')
    await s.close()
    const file = path.join(s.root, 'binder.json')
    const raw = JSON.parse(await fs.readFile(file, 'utf8'))
    delete raw.scraps
    await fs.writeFile(file, JSON.stringify(raw))
    const again = await ProjectStore.open(s.root)
    expect(again.binder.scraps).toEqual([])
    expect(again.binder.manuscript).toEqual(raw.manuscript)
  })
})
