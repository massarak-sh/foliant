import { describe, expect, it, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ProjectStore } from '../../src/main/storage/project'
import { trashItem } from '../../src/shared/binder'
import { dailySeries, niceTicks, summarize, weeklySeries } from '../../src/shared/stats'
import type { CommentRecord, DayStats, RichDoc } from '../../src/shared/types'

const para = (...texts: string[]): RichDoc => ({
  type: 'doc',
  content: texts.map((t) => ({ type: 'paragraph', content: t ? [{ type: 'text', text: t }] : [] }))
})

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'foliant-p3-'))
})

describe('comments and notes', () => {
  it('counts the open comments of each scene, leaving out resolved, deleted and trashed ones', async () => {
    const s = await ProjectStore.create(dir, 'Book')
    const a = s.binder.manuscript[0].children[0].id
    const t = new Date().toISOString()
    const c = (id: string, more = {}): CommentRecord => ({ id, text: 'x', quote: 'y', created: t, modified: t, ...more })
    expect(await s.commentCounts()).toEqual({})
    await s.saveComments(a, { formatVersion: 1, docId: a, comments: [c('1'), c('2'), c('3', { resolved: true }), c('4', { deleted: true })] })
    expect(await s.commentCounts()).toEqual({ [a]: 2 })
    await s.saveBinder(trashItem(s.binder, a))
    expect(await s.commentCounts()).toEqual({})
  })

  it('saves comments and notes, reopens them, and removes them with the trash', async () => {
    const s = await ProjectStore.create(dir, 'Book')
    const id = s.binder.manuscript[0].children[0].id
    const doc: RichDoc = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Snow fell. ' }, { type: 'text', text: 'Mara waited.', marks: [{ type: 'comment', attrs: { id: 'c1' } }] }] }]
    }
    const r = await s.saveDoc(id, doc)
    expect(r.words).toBe(4) // comments never count as words
    const t = new Date().toISOString()
    await s.saveComments(id, { formatVersion: 1, docId: id, comments: [{ id: 'c1', text: 'Too abrupt?', quote: 'Mara waited.', created: t, modified: t }] })
    await s.saveNote(id, para('Mara is 34.'))
    await s.saveNote('project', para('Title ideas'))
    await s.close()

    const again = await ProjectStore.open(s.root)
    expect((await again.loadComments(id)).comments[0].text).toBe('Too abrupt?')
    expect((await again.loadNote(id)).content).toEqual(para('Mara is 34.'))
    expect((await again.loadNote('project')).content).toEqual(para('Title ideas'))
    // An item without notes gets an empty page; bad ids are refused.
    expect((await again.loadNote(again.binder.manuscript[0].id)).modified).toBe('')
    await expect(again.loadNote('../foliant')).rejects.toThrow()

    await again.saveBinder(trashItem(again.binder, id))
    await again.emptyTrash()
    await expect(fs.access(path.join(s.root, 'comments', `${id}.json`))).rejects.toThrow()
    await expect(fs.access(path.join(s.root, 'notes', `${id}.json`))).rejects.toThrow()
    await expect(fs.access(path.join(s.root, 'notes', 'project.json'))).resolves.toBeUndefined()
  })
})

describe('sessions and history', () => {
  it('keeps one record per writing session, and manuscript characters per day', async () => {
    const s = await ProjectStore.create(dir, 'Book')
    const id = s.binder.manuscript[0].children[0].id
    await s.saveDoc(id, para('one two three'))
    await s.saveDoc(id, para('one two three four'))
    expect(s.sessions).toHaveLength(1)
    expect(s.sessions[0]).toMatchObject({ added: 4, removed: 0 })
    const today = Object.values(s.stats.days)[0]
    expect(today.chars).toBe('one two three four'.length)
    await s.close()

    const again = await ProjectStore.open(s.root)
    expect(again.snapshotOfState().sessions).toHaveLength(1)
    // Opening and closing without writing adds no session.
    await again.close()
    const third = await ProjectStore.open(s.root)
    await third.saveDoc(id, para('one two'))
    expect(third.sessions).toHaveLength(2)
    expect(third.sessions[1]).toMatchObject({ added: 0, removed: 2 })
  })

  it('builds daily and weekly series with the manuscript length carried over', () => {
    const days: Record<string, DayStats> = {
      '2026-11-20': { added: 100, removed: 10, total: 900 },
      '2026-12-01': { added: 500, removed: 0, total: 1400 },
      '2026-12-03': { added: 200, removed: 50, total: 1550 },
      '2026-12-04': { added: 300, removed: 0, total: 1850 },
      '2026-12-05': { added: 20, removed: 0, total: 1870 }
    }
    const d = dailySeries(days, 7, '2026-12-05')
    expect(d.map((p) => p.key)).toEqual(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'])
    expect(d[0].total).toBe(900) // carried from Nov 20
    expect(d[3]).toMatchObject({ added: 0, total: 1400 })
    const w = weeklySeries(days, 2, '2026-12-05') // Dec 5 2026 is a Saturday
    expect(w[0].key).toBe('2026-11-23')
    expect(w[1]).toMatchObject({ key: '2026-11-30', added: 1020, removed: 50, total: 1870 })
    const sum = summarize(days, '2026-12-05')
    expect(sum.streak).toBe(3)
    expect(sum.week).toBe(970)
    expect(sum.month).toBe(970)
    expect(sum.best).toEqual({ day: '2026-12-01', added: 500 })
    expect(niceTicks(1870, 3)).toEqual([0, 1000, 2000])
  })
})

describe('dropping below the last binder item', () => {
  it('puts a scene at the end of the last chapter, and a chapter at the end of the manuscript', async () => {
    const { makeItem, moveToManuscriptEnd } = await import('../../src/shared/binder')
    const ch1 = makeItem('chapter', 'One')
    const a = makeItem('scene', 'A')
    const b = makeItem('scene', 'B')
    ch1.children.push(a, b)
    const ch2 = makeItem('chapter', 'Two')
    const c = makeItem('scene', 'C')
    ch2.children.push(c)
    const binder = { formatVersion: 1, manuscript: [ch1, ch2], research: [], scraps: [], trash: [] }
    let r = moveToManuscriptEnd(binder, a.id)
    expect(r.manuscript[1].children.map((x) => x.title)).toEqual(['C', 'A'])
    r = moveToManuscriptEnd(r, ch1.id)
    expect(r.manuscript.map((x) => x.title)).toEqual(['Two', 'One'])
  })
})
