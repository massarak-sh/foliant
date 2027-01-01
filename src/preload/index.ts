import { contextBridge, ipcRenderer } from 'electron'
import type {
  BackupInfo,
  BackupSettings,
  BackupStatus,
  DriveState,
  BinderFile,
  CommentsFile,
  DocFile,
  NoteFile,
  SessionRecord,
  StatsFile,
  Manifest,
  OpenedProject,
  RecentProject,
  RichDoc,
  SaveResult,
  SnapshotFile,
  SnapshotMeta,
  ExportRequest,
  ExportResult,
  PrintResult,
  AppPrefs,
  WritingToolsState
} from '../shared/types'

import type { SearchHit, SearchOptions } from '../shared/search'

const call = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args)

const api = {
  info: () => call<{ version: string; defaultDir: string; platform: string }>('app:info'),
  recent: () => call<RecentProject[]>('app:recent'),
  /** The projects that were open when Foliant was last closed. */
  openTabs: () => call<{ open: string[]; active: string | null }>('app:openTabs'),
  saveOpenTabs: (t: { open: string[]; active: string | null }) => call<void>('app:saveOpenTabs', t),
  forgetRecent: (p: string) => call<void>('app:forgetRecent', p),
  showInFolder: (p: string) => call<void>('app:showInFolder', p),
  chooseFolder: (defaultPath?: string) => call<string | null>('dialog:chooseFolder', defaultPath),

  createProject: (parentDir: string, title: string, author?: string) =>
    call<OpenedProject>('project:create', parentDir, title, author),
  openProjectDialog: () => call<OpenedProject | null>('project:openDialog'),
  openProject: (p: string) => call<OpenedProject>('project:open', p),
  /** Imports a Scrivener project (.scriv folder or backup .zip) as a new Foliant project and opens it. */
  importScrivener: (picked: string, parentDir?: string) => call<OpenedProject>('import:scrivener', picked, parentDir),
  importScrivenerDialog: (kind: 'folder' | 'zip') => call<OpenedProject | null>('import:scrivenerDialog', kind),
  closeProject: (p: string) => call<void>('project:close', p),
  saveBinder: (p: string, binder: BinderFile) => call<void>('project:saveBinder', p, binder),
  saveManifest: (p: string, m: Manifest) => call<void>('project:saveManifest', p, m),
  emptyTrash: (p: string) => call<BinderFile>('project:emptyTrash', p),
  flushProject: (p: string) => call<void>('project:flush', p),
  /** Finds text in every scene of the project (saved text; flush first). */
  search: (p: string, query: string, opts: SearchOptions) => call<SearchHit[]>('project:search', p, query, opts),

  loadDoc: (p: string, id: string) => call<DocFile>('doc:load', p, id),
  saveDoc: (p: string, id: string, content: RichDoc, t?: number) => call<SaveResult>('doc:save', p, id, content, t),
  /** Fire-and-forget copy of the text being typed, kept until the next real save (crash insurance). */
  stageDoc: (p: string, id: string, content: RichDoc, t: number) => ipcRenderer.send('doc:stage', p, id, content, t),

  /** Opens a scene read-only in a small separate window. */
  openQuickRef: (p: string, id: string) => call<void>('quickref:open', p, id),
  loadComments: (p: string, id: string) => call<CommentsFile>('comments:load', p, id),
  /** Open comments per scene, for the whole project. */
  commentCounts: (p: string) => call<Record<string, number>>('comments:counts', p),
  /** Dark title bar and menus to go with the dark color scheme. */
  setDarkFrame: (dark: boolean) => call<void>('theme:dark', dark),
  saveComments: (p: string, id: string, f: CommentsFile) => call<void>('comments:save', p, id, f),
  /** `id` is a binder item id, or 'project' for the project's own notes. */
  loadNote: (p: string, id: string) => call<NoteFile>('note:load', p, id),
  saveNote: (p: string, id: string, content: RichDoc) => call<NoteFile>('note:save', p, id, content),
  getStats: (p: string) => call<{ stats: StatsFile; sessions: SessionRecord[] }>('stats:get', p),

  /** Exports the manuscript (or the chosen items); asks where to save unless a path is given. */
  exportProject: (p: string, req: ExportRequest) => call<ExportResult>('export:run', p, req),
  printProject: (p: string, req: ExportRequest) => call<PrintResult>('export:print', p, req),
  showExported: (file: string) => call<void>('export:show', file),
  openExported: (file: string) => call<string>('export:open', file),
  /** Used only by the hidden PDF window. */
  printJob: (job: string) => call<{ css: string; body: string }>('print:job', job),
  printReady: (job: string) => ipcRenderer.send('print:ready', job),

  listSnapshots: (p: string, id: string) => call<SnapshotMeta[]>('snap:list', p, id),
  /** With `content`, that text is kept instead of the saved one (used just before a paste replaces a whole scene). */
  createSnapshot: (p: string, id: string, name: string, reason?: 'auto-before-paste', content?: RichDoc) =>
    call<SnapshotMeta>('snap:create', p, id, name, reason, content),

  /** Grammarly / ProWritingAid support and Foliant's own spelling check (app-wide). */
  writingToolsState: () => call<WritingToolsState>('tools:state'),
  saveAppPrefs: (p: Partial<AppPrefs>) => call<WritingToolsState>('tools:save', p),
  onWritingTools: (fn: (s: WritingToolsState) => void) => {
    const listener = (_e: unknown, s: WritingToolsState): void => fn(s)
    ipcRenderer.on('tools:state', listener)
    return () => {
      ipcRenderer.removeListener('tools:state', listener)
    }
  },
  getSnapshot: (p: string, id: string, snapId: string) => call<SnapshotFile>('snap:get', p, id, snapId),
  renameSnapshot: (p: string, id: string, snapId: string, name: string) =>
    call<void>('snap:rename', p, id, snapId, name),
  deleteSnapshot: (p: string, id: string, snapId: string) => call<void>('snap:delete', p, id, snapId),
  restoreSnapshot: (p: string, id: string, snapId: string) =>
    call<{ doc: DocFile; result: SaveResult }>('snap:restore', p, id, snapId),

  backupSettings: () => call<BackupSettings>('backup:settings'),
  saveBackupSettings: (s: BackupSettings) => call<BackupSettings>('backup:saveSettings', s),
  backupStatus: () => call<BackupStatus>('backup:status'),
  backupNow: (p: string) =>
    call<{ ok: true; skipped: false; backup: BackupInfo } | { ok: true; skipped: true; lastBackup?: string } | { ok: false; error: string }>(
      'backup:now',
      p
    ),
  listBackups: (p: string) => call<BackupInfo[]>('backup:list', p),
  chooseBackupFolder: (current?: string) => call<string | null>('backup:chooseFolder', current),
  openBackupFolder: () => call<string>('backup:openFolder'),
  /** The backup folder inside Google Drive for desktop, if it is installed. */
  findGoogleDriveFolder: () => call<string | null>('backup:findGoogleDrive'),
  showBackupFile: (file: string) => call<void>('backup:showFile', file),
  /** Unpacks a backup as a new project next to `nextTo` (a project path) and opens it. */
  restoreBackup: (zipPath: string, nextTo?: string) => call<OpenedProject>('backup:restore', zipPath, nextTo),
  restoreBackupDialog: () => call<OpenedProject | null>('backup:restoreDialog'),
  driveSignIn: () => call<DriveState>('drive:signIn'),
  driveCancelSignIn: () => call<void>('drive:cancelSignIn'),
  driveSignOut: () => call<void>('drive:signOut'),
  driveUploadNow: () => call<BackupStatus>('drive:uploadNow'),
  openExternal: (url: string) => call<void>('app:openExternal', url),
  onBackupStatus: (fn: (s: BackupStatus) => void) => {
    const listener = (_e: unknown, s: BackupStatus): void => fn(s)
    ipcRenderer.on('backup:status', listener)
    return () => {
      ipcRenderer.removeListener('backup:status', listener)
    }
  },

  /** Main asks us to push unsaved edits before the window closes. */
  onFlushRequest: (fn: () => Promise<void>) => {
    ipcRenderer.on('app:flush', async () => {
      try {
        await fn()
      } finally {
        ipcRenderer.send('app:flushed')
      }
    })
  }
}

export type FoliantApi = typeof api

contextBridge.exposeInMainWorld('foliant', api)
