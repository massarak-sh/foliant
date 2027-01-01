import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, safeStorage, shell } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { readScrivener, unpackZip } from './import/scrivener'
import { ProjectStore, PROJECT_EXT } from './storage/project'
import { exists, readJson, writeJsonVerified } from './storage/atomic'
import { BackupManager } from './backup/manager'
import { GoogleDrive } from './backup/drive'
import { EXT, runExport, runPrint } from './export/render'
import { makePdfPrinter, makePrinter, registerPrintIpc } from './export/pdf'
import { WritingTools } from './writingTools'
import type { SearchOptions } from '../shared/search'
import type { AppPrefs, BackupSettings, BinderFile, CommentsFile, ExportRequest, Manifest, RecentProject, RichDoc } from '../shared/types'

// Test hook: lets automated tests use a throwaway profile folder.
if (process.env.FOLIANT_USER_DATA) app.setPath('userData', process.env.FOLIANT_USER_DATA)

const stores = new Map<string, ProjectStore>()
let win: BrowserWindow | null = null
let quitting = false
let backups: BackupManager
const writingTools = new WritingTools(
  () => [...new Set(BrowserWindow.getAllWindows().map((w) => w.webContents.session))],
  (st) => win?.webContents.send('tools:state', st)
)

// ---------- backups & Google Drive ----------

const tokenFile = (): string => path.join(app.getPath('userData'), 'google-drive.token')

/** The Google refresh token is encrypted with Windows' own per-user protection (DPAPI). */
async function loadToken(): Promise<string | null> {
  try {
    const raw = await fs.readFile(tokenFile())
    if (raw.subarray(0, 6).toString() === 'plain:') return raw.subarray(6).toString()
    return safeStorage.decryptString(raw)
  } catch {
    return null
  }
}

async function saveToken(t: string | null): Promise<void> {
  if (t === null) {
    await fs.rm(tokenFile(), { force: true })
    return
  }
  const data = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(t) : Buffer.from('plain:' + t)
  await fs.writeFile(tokenFile(), data)
}

/** Names "My Drive" gets in Google Drive for desktop, in the languages most likely to be met. */
const MY_DRIVE_NAMES = ['My Drive', 'Mój dysk', 'Meine Ablage', 'Mon Drive', 'Mi unidad', 'Il mio Drive', 'Мой диск', 'Мій диск', 'Můj disk', 'Mijn Drive', 'Meu Drive']

/** Finds the Google Drive for desktop folder (usually G:\My Drive), or null if it isn't installed. */
async function findGoogleDriveFolder(): Promise<string | null> {
  const home = app.getPath('home')
  const roots: string[] = []
  if (process.platform === 'win32') {
    for (const l of 'GHIJKLMNOPQRSTUVWXYZDEF') roots.push(`${l}:\\`)
  }
  roots.push(home, path.join(home, 'Google Drive'))
  for (const r of roots) {
    for (const n of MY_DRIVE_NAMES) {
      const p = path.join(r, n)
      try {
        if ((await fs.stat(p)).isDirectory()) return path.join(p, 'Foliant Backups')
      } catch {
        /* not here */
      }
    }
  }
  // Old "Backup and Sync" app: a plain "Google Drive" folder in the user's folder.
  const old = path.join(home, 'Google Drive')
  if (await exists(old)) return path.join(old, 'Foliant Backups')
  return null
}

function setupBackups(): void {
  const builtIn = {
    clientId: import.meta.env.MAIN_VITE_GOOGLE_CLIENT_ID ?? '',
    clientSecret: import.meta.env.MAIN_VITE_GOOGLE_CLIENT_SECRET ?? ''
  }
  // A client ID typed in Backup settings wins over one built into the installer.
  const creds = (): { clientId: string; clientSecret: string } => {
    const d = backups.cachedSettings()?.drive
    return d?.clientId ? { clientId: d.clientId, clientSecret: d.clientSecret } : builtIn
  }
  const drive = new GoogleDrive(creds, {
    fetch: (...a) => fetch(...a),
    openExternal: (url) => shell.openExternal(url),
    loadToken,
    saveToken
  })
  backups = new BackupManager({
    userData: app.getPath('userData'),
    defaultFolder: process.env.FOLIANT_BACKUP_DIR || path.join(app.getPath('documents'), 'Foliant Backups'),
    drive,
    onStatus: (s) => win?.webContents.send('backup:status', s)
  })
  backups.hasBuiltInClient = !!builtIn.clientId
  void backups.settings()
  // Check once a minute whether an open project is due for a backup (and retry uploads).
  setInterval(() => void backups.tick([...stores.values()]).catch(() => undefined), 60_000)
}

function store(p: string): ProjectStore {
  const s = stores.get(p)
  if (!s) throw new Error('Project is not open')
  return s
}

// ---------- recent projects & window state ----------

const recentFile = (): string => path.join(app.getPath('userData'), 'recent.json')
const windowFile = (): string => path.join(app.getPath('userData'), 'window.json')
/** Which projects were open (in tab order) and which tab was in front, so the next start reopens them. */
const sessionFile = (): string => path.join(app.getPath('userData'), 'open-projects.json')

interface OpenTabs {
  open: string[]
  active: string | null
}

async function getOpenTabs(): Promise<OpenTabs> {
  try {
    const s = await readJson<Partial<OpenTabs>>(sessionFile())
    const open = Array.isArray(s.open) ? s.open.filter((p): p is string => typeof p === 'string') : []
    return { open, active: typeof s.active === 'string' ? s.active : null }
  } catch {
    return { open: [], active: null }
  }
}

async function getRecent(): Promise<RecentProject[]> {
  try {
    const list = await readJson<RecentProject[]>(recentFile())
    const out: RecentProject[] = []
    for (const r of list) if (await exists(path.join(r.path, 'foliant.json'))) out.push(r)
    return out
  } catch {
    return []
  }
}

async function touchRecent(p: string, title: string): Promise<void> {
  const list = (await getRecent()).filter((r) => r.path !== p)
  list.unshift({ path: p, title, openedAt: new Date().toISOString() })
  await writeJsonVerified(recentFile(), list.slice(0, 12)).catch(() => undefined)
}

async function forgetRecent(p: string): Promise<void> {
  const list = (await getRecent()).filter((r) => r.path !== p)
  await writeJsonVerified(recentFile(), list).catch(() => undefined)
}

function defaultProjectsDir(): string {
  return path.join(app.getPath('documents'), 'Foliant')
}

// ---------- window ----------

async function createWindow(): Promise<void> {
  let bounds: { width: number; height: number; x?: number; y?: number; maximized?: boolean } = {
    width: 1360,
    height: 880
  }
  try {
    bounds = { ...bounds, ...(await readJson<typeof bounds>(windowFile())) }
  } catch {
    /* first run */
  }
  win = new BrowserWindow({
    ...bounds,
    minWidth: 900,
    minHeight: 560,
    show: false,
    title: 'Foliant',
    backgroundColor: '#f6f3ee',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: true
    }
  })
  if (bounds.maximized) win.maximize()
  win.once('ready-to-show', () => win?.show())

  // Never navigate away from the app; open links in the normal browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())

  // Spelling suggestions in the right-click menu.
  win.webContents.on('context-menu', (_e, params) => {
    if (!params.isEditable) return
    const items: Electron.MenuItemConstructorOptions[] = []
    for (const s of params.dictionarySuggestions.slice(0, 6)) {
      items.push({ label: s, click: () => win?.webContents.replaceMisspelling(s) })
    }
    if (params.misspelledWord) {
      items.push({
        label: 'Add to dictionary',
        click: () => win?.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord)
      })
      items.push({ type: 'separator' })
    }
    items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' })
    Menu.buildFromTemplate(items).popup()
  })

  // Before the window closes, ask the editor to hand over any unsaved text and wait for the disk.
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    void shutdown()
  })

  if (process.env.ELECTRON_RENDERER_URL) await win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else await win.loadFile(path.join(__dirname, '../renderer/index.html'))
}

async function saveWindowState(): Promise<void> {
  if (!win) return
  const b = win.getNormalBounds()
  await writeJsonVerified(windowFile(), { ...b, maximized: win.isMaximized() }).catch(() => undefined)
}

async function shutdown(): Promise<void> {
  if (!win) return
  closeQuickRefs()
  await saveWindowState()
  // 1) Ask the renderer to push its pending edits (it replies when they are handed over).
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 8000)
    ipcMain.once('app:flushed', () => {
      clearTimeout(timer)
      resolve()
    })
    win?.webContents.send('app:flush')
  })
  // 2) Wait for every project's write queue, back each project up, then close cleanly.
  for (const s of stores.values()) {
    await s.flush().catch(() => undefined)
    await backups.onClose(s).catch(() => undefined)
    await s.close().catch(() => undefined)
  }
  // 3) Give Google Drive a few seconds; anything not uploaded yet goes up at the next start.
  await Promise.race([backups.processUploads({ force: true }), new Promise((r) => setTimeout(r, 10_000))]).catch(() => undefined)
  stores.clear()
  quitting = true
  win.close()
}

// ---------- quick reference windows ----------

const refWindows = new Map<BrowserWindow, string>()

async function openQuickRef(projectPath: string, id: string): Promise<void> {
  if (!win) return
  const [x, y] = win.getPosition()
  const [w] = win.getSize()
  const ref = new BrowserWindow({
    width: 460,
    height: 620,
    x: x + w - 500,
    y: y + 90,
    minWidth: 300,
    minHeight: 240,
    parent: win, // stays above Foliant's main window, but not above other apps
    title: 'Quick reference',
    backgroundColor: '#f6f6f8',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  })
  refWindows.set(ref, projectPath)
  ref.on('closed', () => refWindows.delete(ref))
  ref.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  ref.webContents.on('will-navigate', (e) => e.preventDefault())
  const hash = `quickref?${new URLSearchParams({ project: projectPath, id }).toString()}`
  if (process.env.ELECTRON_RENDERER_URL) await ref.loadURL(`${process.env.ELECTRON_RENDERER_URL}#${hash}`)
  else await ref.loadFile(path.join(__dirname, '../renderer/index.html'), { hash })
}

/** Loads Foliant's own page into a window, at the given route (#quickref?…, #print?…). */
async function loadRoute(w: BrowserWindow, hash: string): Promise<void> {
  if (process.env.ELECTRON_RENDERER_URL) await w.loadURL(`${process.env.ELECTRON_RENDERER_URL}#${hash}`)
  else await w.loadFile(path.join(__dirname, '../renderer/index.html'), { hash })
}

const exported = new Set<string>()
const printPdf = makePdfPrinter(loadRoute, path.join(__dirname, '../preload/index.js'))
const printer = makePrinter(loadRoute, path.join(__dirname, '../preload/index.js'))

function closeQuickRefs(projectPath?: string): void {
  for (const [w, p] of refWindows) if (!projectPath || p === projectPath) w.close()
}

// ---------- IPC ----------

function handle<A extends unknown[], R>(channel: string, fn: (...args: A) => Promise<R> | R): void {
  ipcMain.handle(channel, async (_e, ...args) => fn(...(args as A)))
}

async function openStore(p: string) {
  const existing = stores.get(p)
  if (existing) return existing.snapshotOfState()
  // If this Foliant has to upgrade an older project, its safety copy goes to the backup folder
  // (in a "Before updates" folder that automatic clean-up never touches).
  const backupDir = await backups.folder().catch(() => null)
  const s = await ProjectStore.open(p, { safetyDirs: backupDir ? [path.join(backupDir, 'Before updates')] : [] })
  stores.set(p, s)
  await touchRecent(p, s.manifest.title)
  return s.snapshotOfState()
}

function registerIpc(): void {
  handle('app:info', () => ({
    version: app.getVersion(),
    defaultDir: defaultProjectsDir(),
    platform: process.platform
  }))
  handle('app:recent', () => getRecent())
  handle('app:openTabs', () => getOpenTabs())
  handle('app:saveOpenTabs', (t: OpenTabs) =>
    writeJsonVerified(sessionFile(), { open: t.open.filter((p) => typeof p === 'string').slice(0, 30), active: t.active ?? null }).catch(() => undefined)
  )
  handle('app:forgetRecent', (p: string) => forgetRecent(p))
  handle('app:showInFolder', (p: string) => shell.openPath(p))

  handle('dialog:chooseFolder', async (defaultPath?: string) => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose where to keep the project',
      defaultPath: defaultPath || defaultProjectsDir(),
      properties: ['openDirectory', 'createDirectory']
    })
    return r.canceled ? null : r.filePaths[0]
  })

  handle('project:create', async (parentDir: string, title: string, author?: string) => {
    await fs.mkdir(parentDir, { recursive: true })
    const s = await ProjectStore.create(parentDir, title, author)
    stores.set(s.root, s)
    await touchRecent(s.root, s.manifest.title)
    return s.snapshotOfState()
  })

  handle('project:openDialog', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Open a Foliant project',
      defaultPath: defaultProjectsDir(),
      buttonLabel: 'Open project',
      properties: ['openDirectory'],
      message: `Choose a project folder (it ends in ${PROJECT_EXT})`
    })
    if (r.canceled || !r.filePaths[0]) return null
    let p = r.filePaths[0]
    if (!(await exists(path.join(p, 'foliant.json')))) {
      // Allow picking the folder that contains a single project.
      const inner = (await fs.readdir(p)).filter((f) => f.endsWith(PROJECT_EXT))
      if (inner.length === 1) p = path.join(p, inner[0])
    }
    return openStore(p)
  })

  handle('project:open', (p: string) => openStore(p))

  // Scrivener import: reads the .scriv project (never changes it) and writes a new Foliant project.
  const importScrivener = async (picked: string, parentDir?: string) => {
    let tmp: string | null = null
    try {
      let src = picked
      if (picked.toLowerCase().endsWith('.zip')) src = tmp = await unpackZip(picked)
      const plan = await readScrivener(src)
      if (tmp) plan.report.source = picked
      const dir = parentDir || defaultProjectsDir()
      await fs.mkdir(dir, { recursive: true })
      const s = await ProjectStore.importNew(dir, plan)
      stores.set(s.root, s)
      await touchRecent(s.root, s.manifest.title)
      return { ...s.snapshotOfState(), imported: plan.report }
    } finally {
      if (tmp) await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined)
    }
  }
  handle('import:scrivener', (picked: string, parentDir?: string) => importScrivener(picked, parentDir))
  handle('import:scrivenerDialog', async (kind: 'folder' | 'zip') => {
    const r = await dialog.showOpenDialog(win!, {
      title: kind === 'zip' ? 'Import a Scrivener backup (.zip)' : 'Import a Scrivener project',
      defaultPath: app.getPath('documents'),
      buttonLabel: 'Import',
      message: kind === 'zip' ? undefined : 'Choose the project folder that ends in .scriv',
      ...(kind === 'zip'
        ? { filters: [{ name: 'Scrivener backup', extensions: ['zip'] }], properties: ['openFile' as const] }
        : { properties: ['openDirectory' as const] })
    })
    if (r.canceled || !r.filePaths[0]) return null
    return importScrivener(r.filePaths[0])
  })

  handle('project:close', async (p: string) => {
    closeQuickRefs(p)
    const s = stores.get(p)
    if (s) {
      await s.flush()
      await backups.onClose(s).catch(() => undefined)
      await s.close()
      stores.delete(p)
      backups.forget(p)
    }
  })

  handle('project:saveBinder', (p: string, binder: BinderFile) => store(p).saveBinder(binder))
  handle('project:saveManifest', (p: string, m: Manifest) => store(p).saveManifest(m))
  handle('project:emptyTrash', (p: string) => store(p).emptyTrash())
  handle('project:flush', (p: string) => store(p).flush())
  handle('project:search', (p: string, q: string, o: SearchOptions) => store(p).search(String(q ?? ''), o ?? {}))

  handle('doc:load', (p: string, id: string) => store(p).loadDoc(id))
  handle('doc:save', (p: string, id: string, content: RichDoc, t?: number) => store(p).saveDoc(id, content, t))
  ipcMain.on('doc:stage', (_e, p: string, id: string, content: RichDoc, t: number) => {
    void stores.get(p)?.stage(id, content, t).catch(() => undefined)
  })

  // Backups
  handle('backup:settings', () => backups.settings())
  handle('backup:saveSettings', (s: BackupSettings) => backups.saveSettings(s))
  handle('backup:status', () => backups.status())
  handle('backup:now', async (p: string) => {
    await store(p).flush()
    return backups.backupProject(store(p), { reason: 'manual' })
  })
  handle('backup:list', (p: string) => backups.listBackups(store(p).manifest))
  handle('backup:chooseFolder', async (current?: string) => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose where to keep backups',
      defaultPath: current || (await backups.folder()),
      properties: ['openDirectory', 'createDirectory']
    })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('backup:openFolder', async () => {
    const f = await backups.folder()
    await fs.mkdir(f, { recursive: true })
    return shell.openPath(f)
  })
  handle('backup:findGoogleDrive', () => findGoogleDriveFolder())
  handle('backup:showFile', (file: string) => shell.showItemInFolder(file))
  handle('backup:restore', async (zipPath: string, nextTo?: string) => {
    const parent = nextTo ? path.dirname(nextTo) : defaultProjectsDir()
    const dest = await backups.restore(zipPath, parent)
    return openStore(dest)
  })
  handle('backup:restoreDialog', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Open a Foliant backup',
      defaultPath: await backups.folder(),
      buttonLabel: 'Restore',
      filters: [{ name: 'Foliant backups', extensions: ['zip'] }],
      properties: ['openFile']
    })
    if (r.canceled || !r.filePaths[0]) return null
    const dest = await backups.restore(r.filePaths[0], defaultProjectsDir())
    return openStore(dest)
  })
  handle('drive:signIn', async () => {
    await backups.settings()
    return backups.signIn()
  })
  handle('drive:cancelSignIn', () => backups.cancelSignIn())
  handle('drive:signOut', () => backups.signOut())
  handle('drive:uploadNow', async () => {
    await backups.tick([])
    await backups.processUploads({ force: true })
    return backups.status()
  })
  handle('app:openExternal', (url: string) => {
    if (/^https:\/\//.test(url)) return shell.openExternal(url)
  })

  registerPrintIpc()
  handle('export:run', async (p: string, req: ExportRequest) => {
    const r = await runExport(store(p), req, printPdf, async (defaultPath, format) => {
      const info = EXT[format]
      const r = await dialog.showSaveDialog(win!, {
        title: 'Export',
        defaultPath: path.isAbsolute(defaultPath) ? defaultPath : path.join(app.getPath('documents'), defaultPath),
        buttonLabel: 'Export',
        filters: [{ name: info.name, extensions: [info.ext] }]
      })
      return r.canceled || !r.filePath ? null : r.filePath
    })
    if (r.ok) exported.add(r.path)
    return r
  })
  handle('export:print', (p: string, req: ExportRequest) => runPrint(store(p), req, printer))
  // Only files Foliant itself just exported can be shown or opened from here.
  handle('export:show', (file: string) => exported.has(file) && shell.showItemInFolder(file))
  handle('export:open', async (file: string) => (exported.has(file) ? shell.openPath(file) : ''))

  handle('quickref:open', (p: string, id: string) => openQuickRef(p, id))
  handle('comments:load', (p: string, id: string) => store(p).loadComments(id))
  handle('comments:counts', (p: string) => store(p).commentCounts())
  handle('theme:dark', (dark: boolean) => {
    nativeTheme.themeSource = dark ? 'dark' : 'system'
  })
  handle('comments:save', (p: string, id: string, f: CommentsFile) => store(p).saveComments(id, f))
  handle('note:load', (p: string, id: string) => store(p).loadNote(id))
  handle('note:save', (p: string, id: string, content: RichDoc) => store(p).saveNote(id, content))
  handle('stats:get', (p: string) => {
    const s = store(p)
    return { stats: s.stats, sessions: s.sessions }
  })

  handle('snap:list', (p: string, id: string) => store(p).listSnapshots(id))
  handle('snap:create', (p: string, id: string, name: string, reason?: string, content?: RichDoc) =>
    store(p).createSnapshot(
      id,
      name,
      reason === 'auto-before-paste' ? reason : 'manual',
      content && typeof content === 'object' && content.type === 'doc' ? content : undefined
    )
  )
  handle('tools:state', () => writingTools.state())
  handle('tools:save', (p: Partial<AppPrefs>) => writingTools.savePrefs(p ?? {}))
  handle('snap:get', (p: string, id: string, snapId: string) => store(p).getSnapshot(id, snapId))
  handle('snap:rename', (p: string, id: string, snapId: string, name: string) =>
    store(p).renameSnapshot(id, snapId, name)
  )
  handle('snap:delete', (p: string, id: string, snapId: string) => store(p).deleteSnapshot(id, snapId))
  handle('snap:restore', (p: string, id: string, snapId: string) => store(p).restoreSnapshot(id, snapId))
}

// ---------- app ----------

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    setupBackups()
    registerIpc()
    await createWindow()
    await writingTools.start().catch(() => undefined)
    // Back up open projects shortly after start and send anything left over to Drive.
    setTimeout(() => void backups.tick([...stores.values()]).catch(() => undefined), 20_000)
  })
  app.on('window-all-closed', () => app.quit())
}
