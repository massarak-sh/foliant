import { promises as fs } from 'node:fs'
import path from 'node:path'
import { exists, readJson, writeFileVerified, writeJsonVerified } from './atomic'
import { verifyBackup, zipProject } from '../backup/zip'
import { DEFAULT_SETTINGS, FORMAT_VERSION, type BinderFile, type Manifest, type StatsFile } from '../../shared/types'

/**
 * Project format upgrades.
 *
 * Every project records the format it was written in (`formatVersion` in foliant.json). When a newer
 * Foliant opens an older project it upgrades it step by step (1 → 2 → 3 …). The rules:
 *
 *  - Before anything is changed, a complete, verified zip of the project is written (a "safety copy").
 *    If that copy cannot be made, the project is not touched and not opened.
 *  - Steps only add or reshape data. They never delete a file or drop text.
 *  - Every file is written with the same verified atomic write as normal saves.
 *  - foliant.json gets the new version number only after its step has fully finished, and each step
 *    can safely run twice. So if the computer dies halfway, the next start simply redoes that step.
 *  - A project from a NEWER Foliant is never opened (and never changed) by an older one.
 */

export interface Migration {
  from: number
  to: number
  /** Shown in the upgrade note. */
  what: string
  run(root: string): Promise<void>
}

const readOr = async <T>(file: string, fallback: T): Promise<T> => {
  try {
    return await readJson<T>(file)
  } catch {
    return fallback
  }
}

export const MIGRATIONS: Migration[] = [
  {
    from: 1,
    to: 2,
    what: 'Tidied the project layout (moved the old "Notes & research" items to the trash, filled in missing settings and folders).',
    async run(root) {
      // binder.json: the separate research area was dropped; its items go to the trash, nothing is lost.
      const binderFile = path.join(root, 'binder.json')
      if (await exists(binderFile)) {
        const b = await readJson<Partial<BinderFile>>(binderFile)
        const binder: BinderFile = {
          formatVersion: 2,
          manuscript: Array.isArray(b.manuscript) ? b.manuscript : [],
          research: [],
          scraps: Array.isArray(b.scraps) ? b.scraps : [],
          trash: [...(Array.isArray(b.research) ? b.research : []), ...(Array.isArray(b.trash) ? b.trash : [])]
        }
        // Keep any field a later version might have added.
        await writeJsonVerified(binderFile, { ...b, ...binder })
      }
      // Folders that newer versions expect.
      for (const d of ['docs', 'snapshots', 'notes', 'comments', 'stats']) await fs.mkdir(path.join(root, d), { recursive: true })
      const statsFile = path.join(root, 'stats/days.json')
      if (!(await exists(statsFile))) {
        const empty: StatsFile = { formatVersion: 2, days: {} }
        await writeJsonVerified(statsFile, empty)
      }
      // foliant.json: fill in settings that older versions did not have. Version is set by the runner.
      const mf = path.join(root, 'foliant.json')
      const m = await readJson<Manifest>(mf)
      m.settings = {
        ...structuredClone(DEFAULT_SETTINGS),
        ...m.settings,
        text: { ...DEFAULT_SETTINGS.text, ...m.settings?.text },
        page: { ...DEFAULT_SETTINGS.page, ...m.settings?.page }
      }
      if (!Array.isArray(m.languages) || !m.languages.length) m.languages = [{ code: 'primary', name: 'Original' }]
      await writeJsonVerified(mf, m)
    }
  }
]

export interface UpgradeInfo {
  from: number
  to: number
  /** The verified zip made before upgrading. */
  safetyCopy: string
  steps: string[]
}

export class NewerProjectError extends Error {
  constructor(public version: number) {
    super(
      `This project was saved by a newer version of Foliant (project format ${version}; this Foliant understands up to ${FORMAT_VERSION}). ` +
        'It has not been changed. Please install the latest Foliant to open it.'
    )
  }
}

/** The project's format version (projects from the very first builds may not say: they are 1). */
export async function projectVersion(root: string): Promise<number> {
  const m = await readOr<Partial<Manifest> | null>(path.join(root, 'foliant.json'), null)
  const v = m?.formatVersion
  return typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.floor(v) : 1
}

export async function assertNotNewer(root: string): Promise<void> {
  const v = await projectVersion(root)
  if (v > FORMAT_VERSION) throw new NewerProjectError(v)
}

function stamp(d = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`
}

/**
 * Writes a verified zip of the whole project into `dir` and returns its path. The zip is a normal
 * Foliant backup, so "Restore a backup" can open it.
 */
export async function writeSafetyCopy(root: string, dir: string, fromVersion: number): Promise<string> {
  const title = path.basename(root).replace(/\.foliant$/i, '')
  const zipped = await zipProject(root, {
    app: 'Foliant',
    kind: 'project-backup',
    reason: 'before-format-upgrade',
    fromFormat: fromVersion,
    toFormat: FORMAT_VERSION,
    title,
    created: new Date().toISOString()
  })
  verifyBackup(zipped.bytes)
  await fs.mkdir(dir, { recursive: true })
  const base = `Foliant backup - ${title} - before update ${stamp()}`
  let file = path.join(dir, `${base}.zip`)
  for (let i = 2; await exists(file); i++) file = path.join(dir, `${base} (${i}).zip`)
  await writeFileVerified(file, zipped.bytes)
  verifyBackup(new Uint8Array(await fs.readFile(file)))
  return file
}

export interface MigrateOptions {
  /**
   * Folders to try for the safety copy, in order. The project's own `.backups/before-update` folder
   * is always tried last.
   */
  safetyDirs?: string[]
  /** For tests: the steps to use. */
  migrations?: Migration[]
  /** For tests: the version to upgrade to. */
  target?: number
}

/**
 * Upgrades the project at `root` to the current format if it is older. Returns what was done, or
 * null when the project was already current. Throws (without changing anything) if it is newer, or
 * if no safety copy could be written.
 */
export async function migrateProject(root: string, opts: MigrateOptions = {}): Promise<UpgradeInfo | null> {
  const target = opts.target ?? FORMAT_VERSION
  const steps = opts.migrations ?? MIGRATIONS
  const from = await projectVersion(root)
  if (from > target) throw new NewerProjectError(from)
  if (from === target) return null

  // 1) Safety copy first. No copy, no upgrade.
  let safetyCopy: string | null = null
  const errors: string[] = []
  for (const dir of [...(opts.safetyDirs ?? []), path.join(root, '.backups', 'before-update')]) {
    try {
      safetyCopy = await writeSafetyCopy(root, dir, from)
      break
    } catch (e) {
      errors.push((e as Error).message)
    }
  }
  if (!safetyCopy) {
    throw new Error(
      `Foliant needs to update this project to its new format, but could not save a safety copy first (${errors.join('; ')}). ` +
        'Nothing was changed. Please check there is free disk space and try again.'
    )
  }

  // 2) Run the steps in order. The version is written after each step.
  const done: string[] = []
  let v = from
  while (v < target) {
    const step = steps.find((s) => s.from === v)
    if (!step) throw new Error(`Foliant cannot update this project from format ${v}. Nothing more was changed; a safety copy is at ${safetyCopy}.`)
    await step.run(root)
    const mf = path.join(root, 'foliant.json')
    const m = await readJson<Manifest>(mf)
    m.formatVersion = step.to
    await writeJsonVerified(mf, m)
    done.push(step.what)
    v = step.to
  }
  await appendLog(root, `${new Date().toISOString()}  format ${from} -> ${v}. Safety copy: ${safetyCopy}\r\n`)
  return { from, to: v, safetyCopy, steps: done }
}

async function appendLog(root: string, line: string): Promise<void> {
  try {
    await fs.mkdir(path.join(root, '.backups'), { recursive: true })
    await fs.appendFile(path.join(root, '.backups', 'upgrades.log'), line)
  } catch {
    /* only a note */
  }
}
