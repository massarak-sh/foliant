import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { exists, readJson, writeFileVerified, writeJsonVerified } from '../storage/atomic'
import type { ProjectStore } from '../storage/project'
import { PROJECT_EXT } from '../storage/project'
import {
  DEFAULT_BACKUP_SETTINGS,
  type BackupInfo,
  type BackupSettings,
  type BackupStatus,
  type DriveState,
  type Manifest
} from '../../shared/types'
import { backupsToRemove, fileStamp, parseFileStamp } from './retention'
import { extractBackup, verifyBackup, zipProject } from './zip'
import { DriveAuthError, type GoogleDrive } from './drive'

interface ProjectState {
  /** Folder name inside the backup folder (stays the same if the project is renamed). */
  folder: string
  title: string
  lastFingerprint?: string
  lastBackup?: string
  lastFile?: string
  /** Zip file names that are safely on Google Drive. */
  uploaded: string[]
}

interface PendingUpload {
  projectId: string
  title: string
  file: string
}

interface StateFile {
  projects: Record<string, ProjectState>
  pending: PendingUpload[]
  lastUpload?: string
  driveEmail?: string
}

export interface BackupManagerOptions {
  userData: string
  defaultFolder: string
  drive?: GoogleDrive
  onStatus?: (s: BackupStatus) => void
}

export type BackupResult =
  | { ok: true; skipped: false; backup: BackupInfo }
  | { ok: true; skipped: true; lastBackup?: string }
  | { ok: false; error: string }

function safeName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/[. ]+$/, '').trim()
  return cleaned.slice(0, 60) || 'Untitled'
}

/**
 * Automatic whole-project backups: a verified zip of the project in the backup folder, old ones
 * thinned out, and (if switched on) each new zip uploaded to Google Drive.
 */
export class BackupManager {
  private settingsCache: BackupSettings | null = null
  private state: StateFile = { projects: {}, pending: [] }
  private loaded = false
  private chains = new Map<string, Promise<unknown>>()
  private running = new Set<string>()
  private errors = new Map<string, string>()
  private paths = new Map<string, string>() // projectId -> project path (for status)
  private uploading: Promise<void> | null = null
  private uploadError: string | undefined
  private authProblem: string | undefined
  private signingIn = false
  private nextUploadTry = 0
  private uploadFailures = 0

  /** The installer carries a Google client ID, so no setup is needed for Drive. */
  hasBuiltInClient = false

  constructor(private opts: BackupManagerOptions) {}

  cachedSettings(): BackupSettings | null {
    return this.settingsCache
  }

  private get settingsFile(): string {
    return path.join(this.opts.userData, 'backup-settings.json')
  }
  private get stateFile(): string {
    return path.join(this.opts.userData, 'backup-state.json')
  }

  // ---------- settings & state ----------

  async settings(): Promise<BackupSettings> {
    if (this.settingsCache) return this.settingsCache
    let s: Partial<BackupSettings> = {}
    try {
      s = await readJson<Partial<BackupSettings>>(this.settingsFile)
    } catch {
      /* first run */
    }
    this.settingsCache = {
      ...structuredClone(DEFAULT_BACKUP_SETTINGS),
      ...s,
      drive: { ...DEFAULT_BACKUP_SETTINGS.drive, ...s.drive, keepDailyDays: 0 },
      keepDailyDays: 0
    }
    return this.settingsCache
  }

  async saveSettings(s: BackupSettings): Promise<BackupSettings> {
    const clean: BackupSettings = {
      ...s,
      everyMinutes: clamp(s.everyMinutes, 5, 24 * 60, 30),
      keepLast: clamp(s.keepLast, 1, 1000, 25),
      // Only the newest N are kept (the old "one a day for N days" option was removed).
      keepDailyDays: 0,
      drive: {
        ...s.drive,
        clientId: s.drive.clientId.trim(),
        clientSecret: s.drive.clientSecret.trim(),
        keepLast: clamp(s.drive.keepLast, 1, 1000, 25),
        keepDailyDays: 0
      }
    }
    await writeJsonVerified(this.settingsFile, clean)
    this.settingsCache = clean
    if (!clean.drive.enabled) this.authProblem = undefined
    this.nextUploadTry = 0
    this.emit()
    return clean
  }

  async folder(): Promise<string> {
    return (await this.settings()).folder || this.opts.defaultFolder
  }

  private async loadState(): Promise<void> {
    if (this.loaded) return
    try {
      const s = await readJson<StateFile>(this.stateFile)
      this.state = { projects: s.projects ?? {}, pending: s.pending ?? [], lastUpload: s.lastUpload, driveEmail: s.driveEmail }
    } catch {
      /* first run */
    }
    this.loaded = true
  }

  private async saveState(): Promise<void> {
    await writeJsonVerified(this.stateFile, this.state).catch(() => undefined)
  }

  /** The project's own folder inside the backup folder; reserved the first time it is backed up. */
  private async projectDir(manifest: Manifest): Promise<string> {
    await this.loadState()
    const root = await this.folder()
    let ps = this.state.projects[manifest.id]
    if (!ps) {
      const used = new Set(Object.values(this.state.projects).map((p) => p.folder.toLowerCase()))
      const base = safeName(manifest.title)
      let name = base
      for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} (${i})`
      ps = { folder: name, title: manifest.title, uploaded: [] }
      this.state.projects[manifest.id] = ps
    }
    ps.title = manifest.title
    return path.join(root, ps.folder)
  }

  private chain<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(id) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    this.chains.set(id, next.catch(() => undefined))
    return next
  }

  // ---------- making backups ----------

  /**
   * Backs up one project. Skips (cheaply) when nothing changed since the last backup, unless
   * `force` is set. The zip is written next to its final name, read back, unpacked and checked
   * file by file before it takes that name.
   */
  backupProject(store: ProjectStore, opts: { force?: boolean; reason?: string } = {}): Promise<BackupResult> {
    const id = store.manifest.id
    this.paths.set(id, store.root)
    return this.chain(id, async () => {
      this.running.add(id)
      this.emit()
      try {
        const dir = await this.projectDir(store.manifest)
        const ps = this.state.projects[id]
        const zipped = await store.exclusive(() =>
          zipProject(store.root, {
            app: 'Foliant',
            kind: 'project-backup',
            projectId: id,
            title: store.manifest.title,
            created: new Date().toISOString(),
            reason: opts.reason ?? 'auto'
          })
        )
        const lastStillThere = ps.lastFile ? await exists(path.join(dir, ps.lastFile)) : false
        if (!opts.force && lastStillThere && zipped.fingerprint === ps.lastFingerprint) {
          this.errors.delete(id)
          return { ok: true as const, skipped: true as const, lastBackup: ps.lastBackup }
        }
        await fs.mkdir(dir, { recursive: true })
        const now = new Date()
        const base = `Foliant backup - ${safeName(store.manifest.title)} ${fileStamp(now)}`
        let name = `${base}.zip`
        for (let i = 2; await exists(path.join(dir, name)); i++) name = `${base}-${i}.zip`
        const file = path.join(dir, name)
        verifyBackup(zipped.bytes)
        await writeFileVerified(file, zipped.bytes)
        verifyBackup(new Uint8Array(await fs.readFile(file)))

        ps.lastFingerprint = zipped.fingerprint
        ps.lastBackup = now.toISOString()
        ps.lastFile = name
        const s = await this.settings()
        await this.thin(dir, ps, s.keepLast, s.keepDailyDays)
        if (s.drive.enabled) this.state.pending.push({ projectId: id, title: store.manifest.title, file })
        await this.saveState()
        this.errors.delete(id)
        const st = await fs.stat(file)
        return { ok: true as const, skipped: false as const, backup: { path: file, name, created: ps.lastBackup, bytes: st.size, onDrive: false } }
      } catch (err) {
        const msg = (err as Error).message
        this.errors.set(id, msg)
        return { ok: false as const, error: msg }
      } finally {
        this.running.delete(id)
        this.emit()
        if ((await this.settings()).drive.enabled) void this.processUploads()
      }
    })
  }

  private async thin(dir: string, ps: ProjectState, keepLast: number, keepDailyDays: number): Promise<void> {
    const list = await this.listIn(dir)
    for (const b of backupsToRemove(list, keepLast, keepDailyDays)) {
      await fs.rm(b.path, { force: true }).catch(() => undefined)
    }
    const left = new Set((await this.listIn(dir)).map((b) => b.name))
    ps.uploaded = ps.uploaded.filter((n) => left.has(n))
  }

  private async listIn(dir: string): Promise<{ name: string; path: string; time: number }[]> {
    if (!(await exists(dir))) return []
    const out: { name: string; path: string; time: number }[] = []
    for (const f of await fs.readdir(dir)) {
      const t = parseFileStamp(f)
      if (t !== null) out.push({ name: f, path: path.join(dir, f), time: t })
    }
    return out
  }

  async listBackups(manifest: Manifest): Promise<BackupInfo[]> {
    await this.loadState()
    const ps = this.state.projects[manifest.id]
    if (!ps) return []
    const dir = path.join(await this.folder(), ps.folder)
    const out: BackupInfo[] = []
    for (const b of await this.listIn(dir)) {
      const st = await fs.stat(b.path).catch(() => null)
      if (!st) continue
      out.push({ path: b.path, name: b.name, created: new Date(b.time).toISOString(), bytes: st.size, onDrive: ps.uploaded.includes(b.name) })
    }
    return out.sort((a, b) => b.created.localeCompare(a.created))
  }

  /** Called every minute: backs up open projects whose time has come. */
  async tick(stores: ProjectStore[]): Promise<void> {
    const s = await this.settings()
    await this.loadState()
    if (s.enabled) {
      for (const st of stores) {
        this.paths.set(st.manifest.id, st.root)
        const last = this.state.projects[st.manifest.id]?.lastBackup
        const due = !last || Date.now() - Date.parse(last) >= s.everyMinutes * 60_000
        if (due && !this.running.has(st.manifest.id)) await this.backupProject(st, { reason: 'timer' })
      }
    }
    if (s.drive.enabled) {
      // Make sure the newest backup of every project reaches Drive, also ones made before Drive was set up.
      for (const [id, ps] of Object.entries(this.state.projects)) {
        if (!ps.lastFile || ps.uploaded.includes(ps.lastFile)) continue
        const file = path.join(await this.folder(), ps.folder, ps.lastFile)
        if (this.state.pending.some((p) => p.file === file) || !(await exists(file))) continue
        this.state.pending.push({ projectId: id, title: ps.title, file })
      }
      if (this.state.pending.length) void this.processUploads()
    }
  }

  /** On closing a project or quitting. */
  async onClose(store: ProjectStore): Promise<void> {
    const s = await this.settings()
    if (s.enabled && s.onClose) await this.backupProject(store, { reason: 'close' })
  }

  // ---------- restoring ----------

  /**
   * Unpacks a backup as a NEW project next to `parentDir` (never over the original). The copy gets
   * its own identity and "(restored …)" in its title so it cannot be confused with the original.
   */
  async restore(zipPath: string, parentDir: string): Promise<string> {
    const bytes = new Uint8Array(await fs.readFile(zipPath))
    const { top } = verifyBackup(bytes)
    const base = top.endsWith(PROJECT_EXT) ? top.slice(0, -PROJECT_EXT.length) : top
    const when = parseFileStamp(path.basename(zipPath))
    const label = new Date(when ?? Date.now()).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    let dest = path.join(parentDir, `${base} (restored ${label})${PROJECT_EXT}`)
    for (let i = 2; await exists(dest); i++) dest = path.join(parentDir, `${base} (restored ${label}, ${i})${PROJECT_EXT}`)
    await fs.mkdir(parentDir, { recursive: true })
    await extractBackup(bytes, dest)
    const mf = path.join(dest, 'foliant.json')
    const m = await readJson<Manifest>(mf)
    m.id = randomBytes(8).toString('hex')
    m.title = `${m.title} (restored ${label})`
    m.modified = new Date().toISOString()
    await writeJsonVerified(mf, m)
    return dest
  }

  // ---------- Google Drive ----------

  async driveState(): Promise<DriveState> {
    const s = await this.settings()
    if (!s.drive.enabled) return { state: 'off' }
    if (!s.drive.clientId && !this.hasBuiltInClient) return { state: 'not-set-up' }
    if (this.signingIn) return { state: 'signing-in' }
    if (this.authProblem) return { state: 'needs-sign-in', message: this.authProblem }
    if (!this.opts.drive || !(await this.opts.drive.hasToken())) return { state: 'signed-out' }
    await this.loadState()
    return { state: 'connected', email: this.state.driveEmail }
  }

  async signIn(): Promise<DriveState> {
    if (!this.opts.drive) throw new Error('Google Drive is not available.')
    this.signingIn = true
    this.emit()
    try {
      const { email } = await this.opts.drive.signIn()
      await this.loadState()
      this.state.driveEmail = email
      this.authProblem = undefined
      this.uploadError = undefined
      this.nextUploadTry = 0
      await this.saveState()
    } finally {
      this.signingIn = false
      this.emit()
    }
    void this.processUploads()
    return this.driveState()
  }

  cancelSignIn(): void {
    this.opts.drive?.cancelSignIn()
  }

  async signOut(): Promise<void> {
    await this.opts.drive?.signOut()
    await this.loadState()
    this.state.driveEmail = undefined
    this.authProblem = undefined
    await this.saveState()
    this.emit()
  }

  /** Uploads every waiting backup, one at a time. Safe to call often. */
  processUploads(opts: { force?: boolean } = {}): Promise<void> {
    if (this.uploading) return this.uploading
    if (!opts.force && Date.now() < this.nextUploadTry) return Promise.resolve()
    this.uploading = this.uploadAll().finally(() => {
      this.uploading = null
      this.emit()
    })
    return this.uploading
  }

  private async uploadAll(): Promise<void> {
    const drive = this.opts.drive
    const s = await this.settings()
    await this.loadState()
    if (!drive || !s.drive.enabled || (!s.drive.clientId && !this.hasBuiltInClient) || this.authProblem || this.signingIn) return
    if (!(await drive.hasToken())) return
    this.emit()
    while (this.state.pending.length) {
      const job = this.state.pending[0]
      try {
        if (await exists(job.file)) {
          const name = path.basename(job.file)
          const bytes = new Uint8Array(await fs.readFile(job.file))
          const folder = await drive.projectFolder(job.projectId, job.title)
          await drive.upload(folder, name, bytes, { foliantBackup: '1', projectId: job.projectId })
          const ps = this.state.projects[job.projectId]
          if (ps && !ps.uploaded.includes(name)) ps.uploaded.push(name)
          this.state.lastUpload = new Date().toISOString()
          // Thin out old copies on Drive with the Drive rules.
          const files = await drive.listBackups(folder)
          const items = files.map((f) => ({ f, time: parseFileStamp(f.name) ?? Date.parse(f.createdTime) }))
          for (const it of backupsToRemove(items, s.drive.keepLast, s.drive.keepDailyDays)) await drive.trash(it.f.id)
        }
        this.state.pending.shift()
        this.uploadError = undefined
        this.uploadFailures = 0
        await this.saveState()
        this.emit()
      } catch (err) {
        if (err instanceof DriveAuthError) {
          this.authProblem = err.message
        } else {
          this.uploadError = (err as Error).message
          this.uploadFailures++
          // Wait a bit longer after each failure (1, 2, 4 … up to 30 minutes).
          this.nextUploadTry = Date.now() + Math.min(30, 2 ** (this.uploadFailures - 1)) * 60_000
        }
        await this.saveState()
        return
      }
    }
  }

  // ---------- status ----------

  async status(): Promise<BackupStatus> {
    await this.loadState()
    const projects: BackupStatus['projects'] = {}
    for (const [id, p] of this.paths) {
      const ps = this.state.projects[id]
      projects[p] = {
        projectPath: p,
        lastBackup: ps?.lastBackup,
        lastError: this.errors.get(id),
        running: this.running.has(id),
        uploaded: !!(ps?.lastFile && ps.uploaded.includes(ps.lastFile))
      }
    }
    return {
      drive: await this.driveState(),
      pendingUploads: this.state.pending.length,
      lastUpload: this.state.lastUpload,
      lastUploadError: this.uploadError,
      projects,
      folder: await this.folder()
    }
  }

  forget(projectPath: string): void {
    for (const [id, p] of this.paths) if (p === projectPath) this.paths.delete(id)
  }

  private emitTimer: NodeJS.Timeout | null = null
  private emit(): void {
    if (!this.opts.onStatus || this.emitTimer) return
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null
      void this.status().then((s) => this.opts.onStatus?.(s)).catch(() => undefined)
    }, 50)
  }
}

function clamp(v: number, min: number, max: number, fallback: number): number {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback
}
