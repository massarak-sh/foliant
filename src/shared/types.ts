/**
 * Foliant project format — shared types.
 *
 * A project is a folder ending in `.foliant`:
 *
 *   My Novel.foliant/
 *     foliant.json            manifest: format version, title, writing defaults, languages
 *     binder.json             the binder tree (manuscript, scraps, trash), titles, kinds, order
 *     docs/<id>.json          text of each binder item (ProseMirror JSON)
 *     docs/<id>@<lang>.json   (phase 5) translation of the same item, side by side
 *     notes/<id>.json         (phase 3) notes attached to an item; notes/project.json for the project
 *     comments/<id>.json      (phase 3) comment threads; anchors live as marks inside the doc
 *     snapshots/<id>/<stamp>.json   snapshots of an item
 *     stats/days.json         per-day words added / removed / project total (history over time)
 *     .journal/journal.log    write-ahead log of edits, replayed after a crash
 *     .backups/<id>/...       rolling copies of previous versions of each file
 *     .lock                   which computer has the project open
 *
 * Everything is plain JSON so it can be read, diffed, backed up and recovered without Foliant.
 */

/**
 * Version of the project format. Bump it only together with a step in src/main/storage/migrate.ts
 * that upgrades older projects (and a test in tests/unit/upgrade.test.ts).
 *  1 = phases 1–3 (Nov–Dec 2026)
 *  2 = Dec 2026: research area folded into the trash, settings filled in, upgrade safety copies
 */
export const FORMAT_VERSION = 2

/** ProseMirror / TipTap JSON document. Kept loose on purpose. */
export interface RichDoc {
  type: 'doc'
  content?: RichNode[]
}
export interface RichNode {
  type: string
  attrs?: Record<string, unknown>
  content?: RichNode[]
  text?: string
  marks?: { type: string; attrs?: Record<string, unknown> }[]
}

/** What a binder item is called. Purely a label: any kind can hold text and children. */
export type ItemKind = 'part' | 'chapter' | 'section' | 'scene' | 'folder' | 'note'

export const ITEM_KINDS: { kind: ItemKind; label: string }[] = [
  { kind: 'part', label: 'Part' },
  { kind: 'chapter', label: 'Chapter' },
  { kind: 'section', label: 'Section' },
  { kind: 'scene', label: 'Scene' },
  { kind: 'folder', label: 'Folder' }
]

export interface BinderItem {
  id: string
  kind: ItemKind
  title: string
  children: BinderItem[]
  /** Collapsed in the binder UI. */
  collapsed?: boolean
  /** Short summary (index card text). */
  synopsis?: string
  /** Included when exporting the manuscript (phase 4). Defaults to true. */
  includeInExport?: boolean
  /** Free label/status, e.g. "Draft", "Revised" (later phases). */
  status?: string
  /** Left over from the removed language versions; kept so nothing in older projects is dropped. */
  titles?: Record<string, string>
  created: string
  modified: string
}

export interface BinderFile {
  formatVersion: number
  manuscript: BinderItem[]
  /** Unused (kept for compatibility); older projects' items here are moved to the trash on open. */
  research: BinderItem[]
  /**
   * Scraps: cut passages and spare scenes kept at hand, below the manuscript. Same structure as the
   * manuscript, but not counted, not exported. Added Dec 2026; older projects get an empty list.
   */
  scraps: BinderItem[]
  trash: BinderItem[]
}

export interface PageSetup {
  /** Paper size for page view and export. */
  paper: 'A4' | 'Letter' | 'A5' | 'B5' | 'Custom'
  widthMm: number
  heightMm: number
  marginTopMm: number
  marginBottomMm: number
  marginLeftMm: number
  marginRightMm: number
}

export interface TextStyle {
  fontFamily: string
  fontSizePt: number
  lineSpacing: number
  /** First-line paragraph indent in em. */
  firstLineIndentEm: number
  /** Space after paragraphs in pt. */
  paragraphSpacingPt: number
}

export interface ProjectSettings {
  /** How the text looks while writing and (by default) in export. */
  text: TextStyle
  page: PageSetup
  /** Daily word goal, 0 = none. */
  dailyGoal: number
}

export interface LanguageInfo {
  /** 'primary' for the original; otherwise a short code such as 'en'. */
  code: string
  /** Shown in the app, e.g. "English". */
  name: string
  /** The book's title in this language (used when exporting the translation). */
  title?: string
}

export interface Manifest {
  formatVersion: number
  app: 'Foliant'
  id: string
  title: string
  author?: string
  created: string
  modified: string
  settings: ProjectSettings
  /** Left over from the removed language versions (always has the 'primary' entry); kept untouched. */
  languages: LanguageInfo[]
  /** Export choices remembered from the last export (phase 4). */
  export?: ExportPrefs
}

export interface DocFile {
  formatVersion: number
  id: string
  /** 'primary' or a language code (phase 5). */
  lang: string
  content: RichDoc
  words: number
  chars: number
  modified: string
}

export interface SnapshotMeta {
  id: string
  docId: string
  name: string
  created: string
  words: number
  /** 'manual' | 'auto-before-restore' | 'auto-daily' */
  reason: string
}

export interface SnapshotFile extends SnapshotMeta {
  formatVersion: number
  content: RichDoc
}

export interface DayStats {
  added: number
  removed: number
  /** Project manuscript total at the last save of the day. */
  total: number
  /** Manuscript characters (with spaces) at the last save of the day. */
  chars?: number
  /**
   * Per scene: [added, removed] comparing the text as it was at the start of the day with now.
   * Kept only for the current day (dropped once the day is over).
   */
  docs?: Record<string, [number, number]>
  /** Counts made before per-scene tracking existed (older Foliant versions), kept as they were. */
  carried?: { added: number; removed: number }
}

export interface StatsFile {
  formatVersion: number
  days: Record<string, DayStats>
}

/** One writing session: from opening the project to closing it. Only sessions with changes are kept. */
export interface SessionRecord {
  /** ISO time of the first change in the session. */
  start: string
  /** ISO time of the last change. */
  end: string
  added: number
  removed: number
}

export interface SessionsFile {
  formatVersion: number
  sessions: SessionRecord[]
}

/** A comment on a stretch of text. The anchor is a `comment` mark with the same id inside the doc. */
export interface CommentRecord {
  id: string
  text: string
  /** The commented text when the comment was made (shown if that text is later deleted). */
  quote: string
  created: string
  modified: string
  resolved?: boolean
  /** Deleted by the user. Kept so that restoring an older snapshot brings the comment back too. */
  deleted?: boolean
}

export interface CommentsFile {
  formatVersion: number
  docId: string
  comments: CommentRecord[]
}

/** Comments still to be dealt with. */
export const openComments = (f: CommentsFile): number => f.comments.filter((c) => !c.resolved && !c.deleted).length

/** Notes attached to a binder item (notes/<id>.json) or to the whole project (notes/project.json). */
export interface NoteFile {
  formatVersion: number
  id: string
  content: RichDoc
  modified: string
}

/** What the renderer receives when a project opens. */
export interface OpenedProject {
  path: string
  manifest: Manifest
  binder: BinderFile
  /** Word counts per doc id, so totals are known without opening each doc. */
  counts: Record<string, { words: number; chars: number }>
  stats: StatsFile
  sessions: SessionRecord[]
  /** Documents whose unsaved edits were recovered from the journal on open. */
  recovered: string[]
  /** Set when this Foliant upgraded the project's format while opening it. */
  upgraded?: { from: number; to: number; safetyCopy: string }
  /** Set once, right after the project was imported from Scrivener. */
  imported?: ImportReport
}

/** What an import brought over (shown once after importing). */
export interface ImportReport {
  source: string
  texts: number
  folders: number
  words: number
  snapshots: number
  notes: number
  comments: number
  /** Pictures, PDFs, web pages… that Foliant cannot hold. */
  skipped: string[]
  /** Documents whose text could not be read. */
  problems: string[]
}

export interface SaveResult {
  ok: boolean
  /** ISO time of the verified write. */
  savedAt?: string
  error?: string
  words: number
  chars: number
  /** Words added/removed by this save compared to the previous version. */
  added: number
  removed: number
  today: DayStats
  /** Words added/removed since the project was opened (text at opening compared with now). */
  session: { added: number; removed: number }
}

export interface RecentProject {
  path: string
  title: string
  openedAt: string
}

export const DEFAULT_SETTINGS: ProjectSettings = {
  text: {
    fontFamily: 'EB Garamond',
    fontSizePt: 12,
    lineSpacing: 1.1,
    firstLineIndentEm: 1.5,
    paragraphSpacingPt: 0
  },
  page: {
    paper: 'A4',
    widthMm: 210,
    heightMm: 297,
    marginTopMm: 25,
    marginBottomMm: 25,
    marginLeftMm: 25,
    marginRightMm: 25
  },
  dailyGoal: 0
}

/** Standard Manuscript Format, used by export (phase 4) as a preset. */
export const MANUSCRIPT_FORMAT: TextStyle = {
  fontFamily: 'Times New Roman',
  fontSizePt: 12,
  lineSpacing: 2,
  firstLineIndentEm: 2.5,
  paragraphSpacingPt: 0
}

// ---------- backups (phase 2) ----------

/** App-wide backup preferences (kept in the app's profile folder, not in a project). */
export interface BackupSettings {
  /** Make zip backups of open projects automatically. */
  enabled: boolean
  /** Where the zip files go. Empty = Documents\Foliant Backups. */
  folder: string
  /** Back up open projects this often (only if something changed). */
  everyMinutes: number
  /** Also back up when a project is closed or the app quits. */
  onClose: boolean
  /** Keep the newest N backups of each project. */
  keepLast: number
  /** No longer used (always 0); older versions also kept one backup a day for this many days. */
  keepDailyDays: number
  drive: DriveSettings
}

export interface DriveSettings {
  /** Upload every new backup to Google Drive. */
  enabled: boolean
  /** OAuth "Desktop app" client from the user's own Google Cloud project. */
  clientId: string
  clientSecret: string
  keepLast: number
  keepDailyDays: number
}

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = {
  enabled: true,
  folder: '',
  everyMinutes: 30,
  onClose: true,
  keepLast: 25,
  keepDailyDays: 0,
  drive: { enabled: false, clientId: '', clientSecret: '', keepLast: 25, keepDailyDays: 0 }
}

export interface BackupInfo {
  /** Full path of the zip file. */
  path: string
  name: string
  created: string
  bytes: number
  /** Uploaded to Google Drive and checked. */
  onDrive: boolean
}

export type DriveState =
  | { state: 'off' }
  | { state: 'not-set-up' }
  | { state: 'signed-out' }
  | { state: 'signing-in' }
  | { state: 'connected'; email?: string }
  | { state: 'needs-sign-in'; message: string }

export interface ProjectBackupStatus {
  projectPath: string
  /** ISO time of the newest local backup (or of the last check that found nothing new). */
  lastBackup?: string
  lastError?: string
  running?: boolean
  /** The newest backup is on Drive. */
  uploaded?: boolean
}

export interface BackupStatus {
  drive: DriveState
  /** Backups waiting to be uploaded to Drive. */
  pendingUploads: number
  lastUpload?: string
  lastUploadError?: string
  projects: Record<string, ProjectBackupStatus>
  folder: string
}

// ---------- export (phase 4) ----------

export type ExportFormat = 'docx' | 'pdf' | 'epub' | 'fb2' | 'txt'

export interface ExportPrefs {
  format: ExportFormat
  /** 'project' = the project's own text and page settings (what the page view shows); 'smf' = Standard Manuscript Format. */
  look: 'project' | 'smf'
  /** Font for Standard Manuscript Format. */
  smfFont: 'Times New Roman' | 'Courier New'
  titlePage: boolean
  partTitles: boolean
  chapterTitles: boolean
  sceneTitles: boolean
  /** Printed between scenes of the same chapter (project look). SMF always uses "#". */
  separator: string
  /** Author name for the title page and book metadata (falls back to the project's author). */
  author: string
  /** Name, address, e-mail… printed at the top left of a Standard Manuscript Format title page. */
  contact: string
  /** No longer used (language versions were removed); older projects may still have it. */
  lang?: string
  /**
   * How pages go on paper when printing or making a PDF: one page per sheet (the project's own page
   * size), or two A5 pages side by side on an A4 sheet in landscape.
   */
  layout?: 'single' | 'twoA5'
}

export const DEFAULT_EXPORT_PREFS: ExportPrefs = {
  format: 'docx',
  look: 'project',
  smfFont: 'Times New Roman',
  titlePage: true,
  partTitles: true,
  chapterTitles: true,
  sceneTitles: false,
  separator: '* * *',
  author: '',
  contact: ''
}

export interface ExportRequest {
  prefs: ExportPrefs
  /** Binder items to include. Items not listed are skipped, but their children are still looked at. */
  ids: string[]
  /** Folder to suggest in the save dialog. */
  defaultDir?: string
  /** Where to save without asking (used by tests). */
  filePath?: string
}

export type ExportResult = { ok: true; path: string; words: number } | { ok: false; canceled?: boolean; error?: string }

export type PrintResult = { ok: true; words: number } | { ok: false; canceled?: boolean; error?: string }

/** App-wide preferences (userData/app-settings.json), the same for every project. */
export interface AppPrefs {
  /**
   * Help Grammarly / ProWritingAid see the text (Windows accessibility interface).
   * auto = while one of them is running; on = always; off = Foliant never switches it on itself.
   */
  grammarTools: 'auto' | 'on' | 'off'
  /** Foliant's own red spelling underlines. */
  spellcheck: boolean
}

export const DEFAULT_APP_PREFS: AppPrefs = { grammarTools: 'auto', spellcheck: true }

export function normalizeAppPrefs(p: Partial<AppPrefs> | null | undefined): AppPrefs {
  const g = p?.grammarTools
  return {
    grammarTools: g === 'on' || g === 'off' || g === 'auto' ? g : DEFAULT_APP_PREFS.grammarTools,
    spellcheck: typeof p?.spellcheck === 'boolean' ? p.spellcheck : DEFAULT_APP_PREFS.spellcheck
  }
}

export interface WritingToolsState {
  prefs: AppPrefs
  /** Grammar tools found running on this computer, e.g. ["Grammarly"]. */
  detected: string[]
  /** Whether the accessibility interface is on right now. */
  accessibility: boolean
}
