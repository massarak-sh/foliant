import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { unzipSync, zipSync, type Zippable } from 'fflate'

/** Inside the project folder, these are never put into a backup (temporary or derivable). */
const SKIP_DIRS = new Set(['.journal', '.backups'])
const SKIP_FILES = new Set(['.lock'])
/** Written into every zip so a backup explains itself. */
export const BACKUP_INFO_FILE = 'foliant-backup.json'

export interface ZippedProject {
  bytes: Uint8Array
  /** Changes whenever any file of the project changes. Used to skip backups when nothing changed. */
  fingerprint: string
  files: number
}

const md5 = (b: Uint8Array): string => createHash('md5').update(b).digest('hex')
const sha = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex')

async function listFiles(root: string, rel = ''): Promise<string[]> {
  const out: string[] = []
  for (const e of await fs.readdir(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) {
      if (!rel && SKIP_DIRS.has(e.name)) continue
      out.push(...(await listFiles(root, r)))
    } else if (e.isFile()) {
      if (!rel && SKIP_FILES.has(e.name)) continue
      if (e.name.endsWith('.tmp')) continue
      out.push(r)
    }
  }
  return out.sort()
}

/**
 * Packs a project folder into a zip held in memory. The zip has one top folder named like the
 * project (e.g. "My Novel.foliant/…"), so unzipping it anywhere gives a project Foliant can open.
 */
export async function zipProject(root: string, info: Record<string, unknown>): Promise<ZippedProject> {
  const top = path.basename(root)
  const files = await listFiles(root)
  const tree: Zippable = {}
  const fp = createHash('sha256')
  const sums: Record<string, string> = {}
  for (const rel of files) {
    const data = new Uint8Array(await fs.readFile(path.join(root, rel)))
    const sum = sha(data)
    sums[rel] = sum
    fp.update(`${rel}\0${sum}\n`)
    tree[`${top}/${rel}`] = [data, { level: rel.endsWith('.json') ? 6 : 0 }]
  }
  const fingerprint = fp.digest('hex')
  const manifest = { ...info, fingerprint, files: sums }
  tree[`${top}/${BACKUP_INFO_FILE}`] = [new TextEncoder().encode(JSON.stringify(manifest, null, 1)), { level: 6 }]
  const bytes = zipSync(tree)
  return { bytes, fingerprint, files: files.length }
}

/** Unpacks a backup in memory and checks every file against the checksums recorded inside it. */
export function verifyBackup(bytes: Uint8Array): { top: string; entries: Record<string, Uint8Array>; info: Record<string, unknown> } {
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(bytes)
  } catch {
    throw new Error('The backup file is damaged (it is not a readable zip).')
  }
  const names = Object.keys(entries)
  const infoName = names.find((n) => n.endsWith(`/${BACKUP_INFO_FILE}`) && n.split('/').length === 2)
  if (!infoName) throw new Error('This zip is not a Foliant backup.')
  const top = infoName.split('/')[0]
  const info = JSON.parse(new TextDecoder().decode(entries[infoName])) as { files?: Record<string, string> }
  for (const [rel, sum] of Object.entries(info.files ?? {})) {
    const e = entries[`${top}/${rel}`]
    if (!e || sha(e) !== sum) throw new Error(`The backup is damaged: ${rel} does not match.`)
  }
  if (!entries[`${top}/foliant.json`]) throw new Error('This backup has no foliant.json.')
  return { top, entries, info: info as Record<string, unknown> }
}

/** Writes a verified backup's files into `dest` (which must not exist yet). */
export async function extractBackup(bytes: Uint8Array, dest: string): Promise<void> {
  const { top, entries } = verifyBackup(bytes)
  await fs.mkdir(dest, { recursive: false })
  for (const [name, data] of Object.entries(entries)) {
    if (name.endsWith('/')) continue
    if (!name.startsWith(`${top}/`)) continue
    const rel = name.slice(top.length + 1)
    if (rel === BACKUP_INFO_FILE) continue
    const parts = rel.split('/')
    if (!rel || parts.some((p) => p === '..' || p === '' || /[:\\]/.test(p))) continue // never write outside dest
    const target = path.join(dest, ...parts)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, data)
  }
}

export { md5 }
