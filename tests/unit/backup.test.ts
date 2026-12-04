import { describe, expect, it, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { zipSync, unzipSync } from 'fflate'
import { ProjectStore } from '../../src/main/storage/project'
import { backupsToRemove, fileStamp, parseFileStamp } from '../../src/main/backup/retention'
import { verifyBackup, zipProject } from '../../src/main/backup/zip'
import { BackupManager } from '../../src/main/backup/manager'
import { DriveAuthError, GoogleDrive } from '../../src/main/backup/drive'
import type { RichDoc } from '../../src/shared/types'

const para = (t: string): RichDoc => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'foliant-bk-'))
})

const H = 3_600_000
const D = 24 * H

describe('retention', () => {
  it('keeps the newest N plus one per day', () => {
    const now = new Date(2026, 11, 10, 12).getTime()
    // 10 backups today (one per hour), and 3 a day for the 5 days before.
    const items = [
      ...Array.from({ length: 10 }, (_, i) => ({ time: now - i * H })),
      ...Array.from({ length: 15 }, (_, i) => ({ time: now - (1 + Math.floor(i / 3)) * D - (i % 3) * H }))
    ]
    const remove = backupsToRemove(items, 4, 3, now)
    const kept = items.filter((i) => !remove.includes(i))
    // 4 newest (all today) + newest of yesterday and the day before = 6
    expect(kept.length).toBe(6)
    expect(kept.some((k) => k.time === now)).toBe(true)
  })

  it('never removes the only backup', () => {
    const old = [{ time: 1 }]
    expect(backupsToRemove(old, 0, 0)).toEqual([])
  })

  it('file stamps round-trip', () => {
    const d = new Date(2026, 11, 4, 18, 30, 5)
    expect(fileStamp(d)).toBe('2026-12-04 18-30-05')
    expect(parseFileStamp(`My Book ${fileStamp(d)}.zip`)).toBe(d.getTime())
    expect(parseFileStamp(`My Book ${fileStamp(d)}-2.zip`)).toBe(d.getTime())
    expect(parseFileStamp('notes.zip')).toBeNull()
  })
})

describe('zip backups', () => {
  it('packs the project without journal and internal copies, and verifies', async () => {
    const s = await ProjectStore.create(dir, 'Book')
    const id = s.binder.manuscript[0].children[0].id
    await s.saveDoc(id, para('Hello there.'))
    const z = await zipProject(s.root, { projectId: s.manifest.id })
    const { top, entries } = verifyBackup(z.bytes)
    expect(top).toBe('Book.foliant')
    const names = Object.keys(entries)
    expect(names).toContain(`Book.foliant/docs/${id}.json`)
    expect(names.some((n) => n.includes('/.journal/') || n.includes('/.backups/'))).toBe(false)
  })

  it('notices a damaged backup', async () => {
    const s = await ProjectStore.create(dir, 'Book')
    const z = await zipProject(s.root, {})
    const entries = unzipSync(z.bytes)
    const key = Object.keys(entries).find((k) => k.endsWith('binder.json'))!
    entries[key] = new TextEncoder().encode('{"tampered":true}')
    expect(() => verifyBackup(zipSync(entries))).toThrow(/damaged/)
    expect(() => verifyBackup(new Uint8Array([1, 2, 3]))).toThrow(/damaged/)
  })
})

describe('BackupManager', () => {
  const make = (extra: Partial<ConstructorParameters<typeof BackupManager>[0]> = {}): BackupManager =>
    new BackupManager({ userData: path.join(dir, 'profile'), defaultFolder: path.join(dir, 'Backups'), ...extra })

  it('backs up, skips when nothing changed, and backs up again after an edit', async () => {
    const s = await ProjectStore.create(path.join(dir, 'projects'), 'Winter')
    const m = make()
    const r1 = await m.backupProject(s)
    expect(r1.ok && !r1.skipped).toBe(true)
    const r2 = await m.backupProject(s)
    expect(r2.ok && r2.skipped).toBe(true)
    await s.saveDoc(s.binder.manuscript[0].children[0].id, para('Snow.'))
    await new Promise((r) => setTimeout(r, 1100)) // a new second, so a new file name
    const r3 = await m.backupProject(s)
    expect(r3.ok && !r3.skipped).toBe(true)
    const list = await m.listBackups(s.manifest)
    expect(list.length).toBe(2)
    expect(list[0].path.startsWith(path.join(dir, 'Backups', 'Winter'))).toBe(true)
  })

  it('restores a backup as a separate copy with its own identity', async () => {
    const s = await ProjectStore.create(path.join(dir, 'projects'), 'Winter')
    const id = s.binder.manuscript[0].children[0].id
    await s.saveDoc(id, para('The original words.'))
    const m = make()
    const r = await m.backupProject(s)
    if (!r.ok || r.skipped) throw new Error('no backup')
    await s.saveDoc(id, para('Changed later.'))
    const dest = await m.restore(r.backup.path, path.join(dir, 'projects'))
    expect(dest).not.toBe(s.root)
    const copy = await ProjectStore.open(dest)
    expect(copy.manifest.id).not.toBe(s.manifest.id)
    expect(copy.manifest.title).toMatch(/^Winter \(restored /)
    expect(JSON.stringify((await copy.loadDoc(id)).content)).toContain('The original words.')
    // The original is untouched.
    expect(JSON.stringify((await s.loadDoc(id)).content)).toContain('Changed later.')
  })

  it('queues uploads and sends them to Drive, keeping them when Drive fails', async () => {
    const s = await ProjectStore.create(path.join(dir, 'projects'), 'Winter')
    const uploads: string[] = []
    let fail = true
    const fakeDrive = {
      hasToken: async () => true,
      projectFolder: async () => 'folder1',
      upload: async (_f: string, name: string) => {
        if (fail) throw new Error('offline')
        uploads.push(name)
        return { id: 'x', name, createdTime: new Date().toISOString() }
      },
      listBackups: async () => [],
      trash: async () => undefined
    } as unknown as GoogleDrive
    const m = make({ drive: fakeDrive })
    const st = await m.settings()
    await m.saveSettings({ ...st, drive: { ...st.drive, enabled: true, clientId: 'abc' } })
    await m.backupProject(s)
    await m.processUploads({ force: true })
    expect((await m.status()).pendingUploads).toBe(1)
    expect((await m.status()).lastUploadError).toBe('offline')
    fail = false
    await m.processUploads({ force: true })
    expect(uploads.length).toBe(1)
    const status = await m.status()
    expect(status.pendingUploads).toBe(0)
    expect(status.projects[s.root].uploaded).toBe(true)
    expect((await m.listBackups(s.manifest))[0].onDrive).toBe(true)
  })

  it('reports an expired Google sign-in instead of retrying forever', async () => {
    const s = await ProjectStore.create(path.join(dir, 'projects'), 'Winter')
    const fakeDrive = {
      hasToken: async () => true,
      projectFolder: async () => {
        throw new DriveAuthError('The Google sign-in has expired. Please sign in again.')
      }
    } as unknown as GoogleDrive
    const m = make({ drive: fakeDrive })
    const st = await m.settings()
    await m.saveSettings({ ...st, drive: { ...st.drive, enabled: true, clientId: 'abc' } })
    await m.backupProject(s)
    await m.processUploads({ force: true })
    const status = await m.status()
    expect(status.drive.state).toBe('needs-sign-in')
    expect(status.pendingUploads).toBe(1)
  })
})

describe('GoogleDrive client', () => {
  function fakeFetch(handler: (url: string, init: RequestInit) => Response): { fetch: typeof fetch; calls: string[] } {
    const calls: string[] = []
    return {
      calls,
      fetch: (async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input)
        calls.push(`${init.method ?? 'GET'} ${url.split('?')[0]}`)
        return handler(url, init)
      }) as typeof fetch
    }
  }
  const json = (v: unknown, status = 200, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json', ...headers } })

  const deps = (f: typeof fetch, token: string | null = 'refresh-1') => ({
    fetch: f,
    openExternal: () => undefined,
    loadToken: async () => token,
    saveToken: async () => undefined
  })

  it('uploads with a resumable session and checks the checksum', async () => {
    const bytes = new TextEncoder().encode('zip bytes')
    const md5 = createHash('md5').update(bytes).digest('hex')
    const { fetch, calls } = fakeFetch((url, init) => {
      if (url.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'a', expires_in: 3600 })
      if (url.includes('uploadType=resumable')) return json({}, 200, { Location: 'https://upload.example/session1' })
      if (url === 'https://upload.example/session1') {
        expect(init.method).toBe('PUT')
        return json({ id: 'f1', name: 'b.zip', createdTime: 'x', md5Checksum: md5 })
      }
      throw new Error('unexpected ' + url)
    })
    const d = new GoogleDrive(() => ({ clientId: 'c', clientSecret: 's' }), deps(fetch))
    const f = await d.upload('folder', 'b.zip', bytes, { foliantBackup: '1' })
    expect(f.id).toBe('f1')
    expect(calls[0]).toBe('POST https://oauth2.googleapis.com/token')
  })

  it('rejects an upload whose checksum does not match', async () => {
    const { fetch, calls } = fakeFetch((url) => {
      if (url.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'a', expires_in: 3600 })
      if (url.includes('uploadType=resumable')) return json({}, 200, { Location: 'https://upload.example/s' })
      if (url === 'https://upload.example/s') return json({ id: 'f1', name: 'b.zip', createdTime: 'x', md5Checksum: 'wrong' })
      return json({ id: 'f1' })
    })
    const d = new GoogleDrive(() => ({ clientId: 'c', clientSecret: 's' }), deps(fetch))
    await expect(d.upload('folder', 'b.zip', new Uint8Array([1]), {})).rejects.toThrow(/did not match/)
    expect(calls.some((c) => c.startsWith('PATCH'))).toBe(true) // the bad copy is moved to Drive's trash
  })

  it('turns an expired refresh token into a sign-in request', async () => {
    const { fetch } = fakeFetch(() => json({ error: 'invalid_grant' }, 400))
    const d = new GoogleDrive(() => ({ clientId: 'c', clientSecret: 's' }), deps(fetch))
    await expect(d.email()).rejects.toBeInstanceOf(DriveAuthError)
  })

  it('signs in through the browser and a local address, with PKCE', async () => {
    let saved: string | null = null
    let tokenBody: URLSearchParams | null = null
    const { fetch } = fakeFetch((url, init) => {
      if (url.startsWith('https://oauth2.googleapis.com/token')) {
        tokenBody = init.body as URLSearchParams
        return json({ access_token: 'a', expires_in: 3600, refresh_token: 'r1' })
      }
      if (url.includes('/about')) return json({ user: { emailAddress: 'writer@example.com' } })
      throw new Error('unexpected ' + url)
    })
    const http = await import('node:http')
    const d = new GoogleDrive(() => ({ clientId: 'c', clientSecret: 's' }), {
      fetch,
      loadToken: async () => saved,
      saveToken: async (t) => {
        saved = t
      },
      // Pretend to be the browser: Google redirects back to the local address with a code.
      openExternal: (authUrl) => {
        const u = new URL(authUrl)
        expect(u.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file')
        expect(u.searchParams.get('code_challenge_method')).toBe('S256')
        const back = `${u.searchParams.get('redirect_uri')}/?code=CODE1&state=${u.searchParams.get('state')}`
        http.get(back, (res) => res.resume())
      }
    })
    const r = await d.signIn()
    expect(r.email).toBe('writer@example.com')
    expect(saved).toBe('r1')
    expect(tokenBody!.get('code')).toBe('CODE1')
    expect(tokenBody!.get('code_verifier')).toBeTruthy()
  })

  it('finds or creates the backup folders', async () => {
    const created: string[] = []
    const { fetch } = fakeFetch((url, init) => {
      if (url.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'a', expires_in: 3600 })
      if (url.includes('/files?') && (init.method ?? 'GET') === 'GET') {
        const q = new URL(url).searchParams.get('q')!
        return json({ files: q.includes("value='root'") ? [{ id: 'root1', name: 'Foliant Backups' }] : [] })
      }
      if (url.includes('/files?fields=id') && init.method === 'POST') {
        created.push(JSON.parse(String(init.body)).name)
        return json({ id: 'proj1' })
      }
      throw new Error('unexpected ' + url)
    })
    const d = new GoogleDrive(() => ({ clientId: 'c', clientSecret: 's' }), deps(fetch))
    expect(await d.projectFolder('p1', 'Winter')).toBe('proj1')
    expect(created).toEqual(['Winter'])
  })
})
