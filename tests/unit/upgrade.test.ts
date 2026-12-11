import { describe, expect, it, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { ProjectStore } from '../../src/main/storage/project'
import { migrateProject, NewerProjectError, projectVersion, type Migration } from '../../src/main/storage/migrate'
import { extractBackup, verifyBackup } from '../../src/main/backup/zip'
import { BackupManager } from '../../src/main/backup/manager'
import { readJson, writeJsonVerified } from '../../src/main/storage/atomic'
import { walk } from '../../src/shared/binder'
import { docToText } from '../../src/shared/text'
import { FORMAT_VERSION, type BinderFile, type Manifest } from '../../src/shared/types'

/** A project exactly as Foliant phase 1 wrote it (format 1), including an edit left in the journal. */
const FIXTURE = path.resolve(__dirname, '../fixtures/upgrade/Old Novel.foliant')

let dir: string
let project: string
let safety: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'foliant-upgrade-'))
  project = path.join(dir, 'Old Novel.foliant')
  safety = path.join(dir, 'Backups', 'Before updates')
  await fs.cp(FIXTURE, project, { recursive: true })
})

async function listFiles(root: string, rel = ''): Promise<string[]> {
  const out: string[] = []
  for (const e of await fs.readdir(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) out.push(...(await listFiles(root, r)))
    else out.push(r)
  }
  return out.sort()
}

async function fingerprint(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const f of await listFiles(root)) out[f] = createHash('sha256').update(await fs.readFile(path.join(root, f))).digest('hex')
  return out
}

describe('upgrading an old project when a new Foliant opens it', () => {
  it('upgrades format 1 to the current format without losing anything', async () => {
    const before = await listFiles(project)
    const s = await ProjectStore.open(project, { safetyDirs: [safety] })
    expect(s.upgraded).toMatchObject({ from: 1, to: FORMAT_VERSION })
    expect(s.manifest.formatVersion).toBe(FORMAT_VERSION)

    // Every file that was there is still there (the journal is emptied once replayed, by design).
    const after = new Set(await listFiles(project))
    for (const f of before) expect(after.has(f), f).toBe(true)

    // Text: every scene, the trash, the old research item, and the edit that only lived in the journal.
    const text = async (id: string): Promise<string> => docToText((await s.loadDoc(id)).content)
    expect(await text('sc1')).toBe('Anna came down the stairs.\nThe music stopped.')
    expect(await text('sc2')).toBe('Later, in the garden, nobody spoke. Then Anna laughed.')
    expect(await text('tr1')).toBe('An old opening.')
    expect(await text('rs1')).toBe('Anna: 19, stubborn.')
    expect(s.recovered).toContain('sc2')

    // The research area is folded into the trash, not dropped.
    expect([...walk(s.binder.trash)].map((i) => i.id)).toEqual(['rs1', 'tr1'])
    expect(s.binder.research).toEqual([])
    expect([...walk(s.binder.manuscript)].map((i) => i.title)).toEqual(['Chapter One', 'The ball', 'After the ball'])

    // Settings she chose are kept; missing ones get defaults.
    expect(s.manifest.settings.text.fontSizePt).toBe(13)
    expect(s.manifest.settings.dailyGoal).toBe(500)
    expect(s.manifest.settings.text.firstLineIndentEm).toBe(1.5)
    expect(s.manifest.title).toBe('Old Novel')
    expect(s.manifest.id).toBe('0011223344556677')

    // Snapshots and history.
    const snaps = await s.listSnapshots('sc1')
    expect(snaps.map((x) => x.name)).toEqual(['First draft'])
    expect(s.stats.days['2026-11-27']).toMatchObject({ added: 120, removed: 10 })

    // Writing still works after the upgrade.
    const r = await s.saveDoc('sc1', { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'New words here.' }] }] })
    expect(r.ok).toBe(true)
    await s.close()
  })

  it('saves a verified safety copy of the old project first, and it can be restored', async () => {
    const s = await ProjectStore.open(project, { safetyDirs: [safety] })
    const zip = s.upgraded!.safetyCopy
    expect(path.dirname(zip)).toBe(safety)
    expect(path.basename(zip)).toMatch(/^Foliant backup - Old Novel - before update .*\.zip$/)
    const { info } = verifyBackup(new Uint8Array(await fs.readFile(zip)))
    expect(info).toMatchObject({ reason: 'before-format-upgrade', fromFormat: 1, toFormat: FORMAT_VERSION })
    await s.close()

    // The copy is the project as it was (format 1, with the journaled edit already applied).
    const restored = path.join(dir, 'restored', 'Old Novel.foliant')
    await fs.mkdir(path.dirname(restored))
    await extractBackup(new Uint8Array(await fs.readFile(zip)), restored)
    expect(await projectVersion(restored)).toBe(1)
    const b = await readJson<BinderFile>(path.join(restored, 'binder.json'))
    expect(b.research.map((i) => i.id)).toEqual(['rs1'])
    const sc2 = await readJson<{ content: never }>(path.join(restored, 'docs/sc2.json'))
    expect(docToText(sc2.content)).toContain('Anna laughed')
  })

  it('does not upgrade (or copy) again the next time', async () => {
    const s = await ProjectStore.open(project, { safetyDirs: [safety] })
    await s.close()
    const again = await ProjectStore.open(project, { safetyDirs: [safety] })
    expect(again.upgraded).toBeNull()
    expect(again.snapshotOfState().upgraded).toBeUndefined()
    expect(await fs.readdir(safety)).toHaveLength(1)
    await again.close()
  })

  it('also upgrades a restored old backup that is opened later', async () => {
    const s = await ProjectStore.open(project, { safetyDirs: [safety] })
    await s.close()
    const m = new BackupManager({ userData: path.join(dir, 'profile'), defaultFolder: path.join(dir, 'Backups') })
    const restored = await m.restore(s.upgraded!.safetyCopy, path.join(dir, 'restored'))
    const r = await ProjectStore.open(restored, { safetyDirs: [safety] })
    expect(r.upgraded?.from).toBe(1)
    expect(docToText((await r.loadDoc('sc2')).content)).toContain('Anna laughed')
    await r.close()
  })

  it('puts the safety copy inside the project if the backup folder cannot be used', async () => {
    const blocked = path.join(dir, 'not-a-folder')
    await fs.writeFile(blocked, 'x')
    const s = await ProjectStore.open(project, { safetyDirs: [path.join(blocked, 'Before updates')] })
    expect(s.upgraded!.safetyCopy.startsWith(path.join(project, '.backups', 'before-update'))).toBe(true)
    await s.close()
  })

  it('changes nothing and refuses to open if no safety copy can be made', async () => {
    await fs.rm(path.join(project, '.journal'), { recursive: true }) // keep the comparison simple
    await fs.writeFile(path.join(project, '.backups'), 'in the way') // a file where the folder would go
    const blocked = path.join(dir, 'not-a-folder')
    await fs.writeFile(blocked, 'x')
    const before = await fingerprint(project)
    await expect(ProjectStore.open(project, { safetyDirs: [path.join(blocked, 'x')] })).rejects.toThrow(/safety copy/)
    expect(await fingerprint(project)).toEqual(before)
  })

  it('never opens or touches a project from a newer Foliant', async () => {
    const mf = path.join(project, 'foliant.json')
    const m = await readJson<Manifest>(mf)
    await writeJsonVerified(mf, { ...m, formatVersion: FORMAT_VERSION + 1 })
    const before = await fingerprint(project)
    await expect(ProjectStore.open(project, { safetyDirs: [safety] })).rejects.toBeInstanceOf(NewerProjectError)
    expect(await fingerprint(project)).toEqual(before) // the journal was not replayed either
    await expect(fs.readdir(safety)).rejects.toThrow()
  })

  it('treats a project with no version number as format 1', async () => {
    const mf = path.join(project, 'foliant.json')
    const { formatVersion: _v, ...m } = await readJson<Manifest>(mf)
    await writeJsonVerified(mf, m)
    expect(await projectVersion(project)).toBe(1)
    const s = await ProjectStore.open(project, { safetyDirs: [safety] })
    expect(s.manifest.formatVersion).toBe(FORMAT_VERSION)
    await s.close()
  })

  it('a step interrupted halfway is simply redone next time', async () => {
    let calls = 0
    const flaky: Migration[] = [
      {
        from: 1,
        to: 2,
        what: 'test',
        async run(root) {
          calls++
          const f = path.join(root, 'binder.json')
          const b = await readJson<BinderFile & { marker?: number }>(f)
          await writeJsonVerified(f, { ...b, marker: (b.marker ?? 0) + 1 })
          if (calls === 1) throw new Error('power cut')
        }
      }
    ]
    await expect(migrateProject(project, { safetyDirs: [safety], migrations: flaky, target: 2 })).rejects.toThrow('power cut')
    expect(await projectVersion(project)).toBe(1) // not marked as upgraded
    const r = await migrateProject(project, { safetyDirs: [safety], migrations: flaky, target: 2 })
    expect(r).toMatchObject({ from: 1, to: 2 })
    expect(await projectVersion(project)).toBe(2)
  })

  it('runs several steps in order (1 → 2 → 3) with one safety copy', async () => {
    const order: number[] = []
    const steps: Migration[] = [
      { from: 2, to: 3, what: 'b', run: async () => void order.push(3) },
      { from: 1, to: 2, what: 'a', run: async () => void order.push(2) }
    ]
    const r = await migrateProject(project, { safetyDirs: [safety], migrations: steps, target: 3 })
    expect(order).toEqual([2, 3])
    expect(r?.steps).toEqual(['a', 'b'])
    expect(await projectVersion(project)).toBe(3)
    expect(await fs.readdir(safety)).toHaveLength(1)
    expect(await fs.readFile(path.join(project, '.backups', 'upgrades.log'), 'utf8')).toMatch(/format 1 -> 3/)
  })

  it('a project made by this version needs no upgrade', async () => {
    const s = await ProjectStore.create(dir, 'Fresh')
    await s.close()
    const again = await ProjectStore.open(s.root, { safetyDirs: [safety] })
    expect(again.upgraded).toBeNull()
    await again.close()
  })
})

describe('installing a new version keeps her data', () => {
  const pkg = JSON.parse(require('node:fs').readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'))

  it('the installer never deletes app data and keeps the same app identity', () => {
    // userData (settings, recent projects, window layout, Drive sign-in) lives in
    // %APPDATA%\<productName>. Changing productName or appId would make a new version look for it elsewhere.
    expect(pkg.productName).toBe('Foliant')
    expect(pkg.build.productName).toBe('Foliant')
    expect(pkg.build.appId).toBe('app.foliant.writer')
    expect(pkg.build.nsis.deleteAppDataOnUninstall ?? false).toBe(false)
    expect(pkg.build.nsis.perMachine).toBe(false)
  })

  it('the app never writes inside its own install folder', async () => {
    const files = (await listFiles(path.resolve(__dirname, '../../src/main'))).filter((f) => f.endsWith('.ts'))
    for (const f of files) {
      const src = await fs.readFile(path.resolve(__dirname, '../../src/main', f), 'utf8')
      expect(src, f).not.toMatch(/getAppPath\(|resourcesPath|getPath\(['"]exe['"]\)/)
    }
  })

  it('reads app settings written by older versions', async () => {
    const userData = path.join(dir, 'profile')
    await fs.mkdir(userData)
    await fs.writeFile(
      path.join(userData, 'backup-settings.json'),
      JSON.stringify({ enabled: true, folder: 'D:\\Mine', everyMinutes: 15, onClose: true, keepLast: 7, keepDailyDays: 14, drive: { enabled: true, clientId: 'x', clientSecret: 'y', keepLast: 3, keepDailyDays: 30 } })
    )
    const m = new BackupManager({ userData, defaultFolder: path.join(dir, 'Backups') })
    const s = await m.settings()
    expect(s).toMatchObject({ folder: 'D:\\Mine', everyMinutes: 15, keepLast: 7, keepDailyDays: 0, drive: { enabled: true, clientId: 'x', keepLast: 3 } })
  })
})
