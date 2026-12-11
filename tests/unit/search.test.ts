import { describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { findAll, searchRegex, searchTexts, snippets } from '../../src/shared/search'
import { ProjectStore } from '../../src/main/storage/project'
import { makeItem } from '../../src/shared/binder'
import type { RichDoc } from '../../src/shared/types'

const para = (...texts: string[]): RichDoc => ({
  type: 'doc',
  content: texts.map((t) => ({ type: 'paragraph', content: t ? [{ type: 'text', text: t }] : [] }))
})

describe('search', () => {
  it('ignores case unless asked, and can match whole words only (any script)', () => {
    const t = 'Anna and the anniversary. АННА пришла, Анна ушла.'
    expect(findAll(t, searchRegex('anna'))).toHaveLength(1)
    expect(findAll(t, searchRegex('ann'))).toHaveLength(2)
    expect(findAll(t, searchRegex('ann', { wholeWord: true }))).toHaveLength(0)
    expect(findAll(t, searchRegex('анна'))).toHaveLength(2)
    expect(findAll(t, searchRegex('Анна', { matchCase: true }))).toHaveLength(1)
    expect(findAll(t, searchRegex('анна', { wholeWord: true }))).toHaveLength(2)
  })

  it('finds curly quotes when a straight one is typed, and any spacing between words', () => {
    expect(findAll('She didn’t  know.', searchRegex("didn't know"))).toEqual([[4, 16]])
  })

  it('treats the query as plain text', () => {
    expect(findAll('a.b axb (c)', searchRegex('a.b'))).toEqual([[0, 3]])
    expect(findAll('a.b axb (c)', searchRegex('(c)'))).toEqual([[8, 11]])
    expect(searchRegex('   ')).toBeNull()
  })

  it('makes short one-line snippets around each match', () => {
    const text = 'First paragraph here.\nThe ball was over and everyone went home after a long night of dancing and talking.'
    const s = snippets(text, findAll(text, searchRegex('ball')))
    expect(s[0]).toMatchObject({ n: 0, match: 'ball' })
    expect(s[0].before).toContain('¶')
    expect(s[0].after.endsWith('…')).toBe(true)
  })

  it('lists items with matches in order and says when only the title matches', () => {
    const hits = searchTexts(
      [
        { id: 'a', title: 'The ball', area: 'manuscript', text: 'Nothing here.' },
        { id: 'b', title: 'Garden', area: 'manuscript', text: 'A ball, another ball.' },
        { id: 'c', title: 'Old', area: 'trash', text: 'ball' }
      ],
      'ball'
    )
    expect(hits.map((h) => [h.id, h.count, h.inTitle, h.area])).toEqual([
      ['a', 0, true, 'manuscript'],
      ['b', 2, false, 'manuscript'],
      ['c', 1, false, 'trash']
    ])
  })

  it('searches the whole project, including unsaved-but-flushed text and the trash', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'foliant-search-'))
    const s = await ProjectStore.create(dir, 'Book')
    const scene = s.binder.manuscript[0].children[0]
    const extra = makeItem('scene', 'Cut')
    await s.saveBinder({ ...s.binder, trash: [extra] })
    await s.saveDoc(scene.id, para('The letter arrived.', 'She burned the letter.'))
    await s.saveDoc(extra.id, para('An old letter.'))
    const hits = await s.search('letter')
    expect(hits.map((h) => [h.title, h.count, h.area])).toEqual([
      ['Scene 1', 2, 'manuscript'],
      ['Cut', 1, 'trash']
    ])
    expect(await s.search('LETTER', { matchCase: true })).toEqual([])
    await s.close()
  })
})
