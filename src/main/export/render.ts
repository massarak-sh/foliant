import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { ExportRequest, ExportResult, RichDoc } from '../../shared/types'
import { DEFAULT_EXPORT_PREFS } from '../../shared/types'
import { walk } from '../../shared/binder'
import { docKey } from '../../shared/translation'
import { docToText } from '../../shared/text'
import { compile, exportFileName, resolveLook, type Manuscript, type ResolvedLook } from '../../shared/export/compile'
import { printHtml } from '../../shared/export/html'
import { toEpub } from '../../shared/export/epub'
import { toFb2 } from '../../shared/export/fb2'
import type { ProjectStore } from '../storage/project'
import { toDocx } from './docx'

export const EXT: Record<string, { ext: string; name: string }> = {
  docx: { ext: 'docx', name: 'Word document' },
  pdf: { ext: 'pdf', name: 'PDF' },
  epub: { ext: 'epub', name: 'EPUB e-book' },
  fb2: { ext: 'fb2', name: 'FictionBook e-book' }
}

/** Builds the manuscript from what is saved on disk (the caller flushes unsaved edits first). */
export async function buildManuscript(
  store: ProjectStore,
  req: ExportRequest
): Promise<{ ms: Manuscript; look: ResolvedLook; untranslated: number }> {
  const prefs = { ...DEFAULT_EXPORT_PREFS, ...req.prefs }
  const lang = prefs.lang && prefs.lang !== 'primary' && store.manifest.languages.some((l) => l.code === prefs.lang) ? prefs.lang : null
  if (!lang) prefs.lang = 'primary'
  const selected = new Set(req.ids)
  const docs: Record<string, RichDoc> = {}
  let untranslated = 0
  for (const it of walk(store.binder.manuscript)) {
    if (!selected.has(it.id)) continue
    try {
      const original = (await store.loadDoc(it.id)).content
      if (lang) {
        // A scene that is not translated yet is exported in the original, so nothing goes missing.
        const t = await store.loadDoc(docKey(it.id, lang))
        if (t.words > 0) docs[it.id] = t.content
        else {
          docs[it.id] = original
          if (docToText(original).trim()) untranslated++
        }
      } else docs[it.id] = original
    } catch {
      /* an item without a text file exports as empty */
    }
  }
  const ms = compile(store.manifest, store.binder.manuscript, selected, docs, prefs)
  return { ms, look: resolveLook(store.manifest, prefs, ms.author), untranslated }
}

export async function renderExport(
  store: ProjectStore,
  req: ExportRequest,
  pdf: PdfPrinter
): Promise<{ data: Uint8Array; words: number; untranslated: number }> {
  const prefs = { ...DEFAULT_EXPORT_PREFS, ...req.prefs }
  const { ms, look, untranslated } = await buildManuscript(store, req)
  const meta = { id: store.manifest.id, date: new Date(), titlePage: prefs.titlePage }
  let data: Uint8Array
  switch (prefs.format) {
    case 'docx':
      data = await toDocx(ms, look, prefs)
      break
    case 'pdf':
      data = await pdf(printHtml(ms, look, prefs))
      break
    case 'epub':
      data = toEpub(ms, look, meta)
      break
    case 'fb2':
      data = new TextEncoder().encode(toFb2(ms, look, meta))
      break
    default:
      throw new Error(`Unknown format: ${String(prefs.format)}`)
  }
  return { data, words: ms.words, untranslated }
}

/** Writes next to the target first and renames, so a failed export never leaves half a file. */
export async function writeExport(file: string, data: Uint8Array): Promise<void> {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(3).toString('hex')}.tmp`)
  try {
    await fs.writeFile(tmp, data)
    await fs.rename(tmp, file)
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
    const err = e as NodeJS.ErrnoException
    if (err.code === 'EBUSY' || err.code === 'EPERM') {
      throw new Error(`Couldn't replace "${path.basename(file)}". Is it open in another program (Word, a PDF viewer)? Close it and try again.`)
    }
    throw e
  }
}

export type PdfPrinter = (html: { css: string; body: string }) => Promise<Uint8Array>

export async function runExport(
  store: ProjectStore,
  req: ExportRequest,
  pdf: PdfPrinter,
  askPath: (defaultPath: string, format: string) => Promise<string | null>
): Promise<ExportResult> {
  const prefs = { ...DEFAULT_EXPORT_PREFS, ...req.prefs }
  const info = EXT[prefs.format]
  if (!info) return { ok: false, error: 'Unknown format' }
  let file = req.filePath ?? null
  if (!file) {
    const lang = prefs.lang && prefs.lang !== 'primary' ? store.manifest.languages.find((l) => l.code === prefs.lang) : undefined
    const base = lang ? `${lang.title?.trim() || store.manifest.title} (${lang.name})` : store.manifest.title
    file = await askPath(path.join(req.defaultDir || '', exportFileName(base, info.ext)), prefs.format)
    if (!file) return { ok: false, canceled: true }
  }
  if (!file.toLowerCase().endsWith('.' + info.ext)) file += '.' + info.ext
  try {
    await store.flush()
    const { data, words, untranslated } = await renderExport(store, req, pdf)
    await writeExport(file, data)
    return { ok: true, path: file, words, ...(untranslated ? { untranslated } : {}) }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
