import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { ExportRequest, ExportResult, PrintResult, RichDoc } from '../../shared/types'
import { DEFAULT_EXPORT_PREFS } from '../../shared/types'
import { walk } from '../../shared/binder'
import { compile, exportFileName, resolveLook, type Manuscript, type ResolvedLook } from '../../shared/export/compile'
import { a5Look, printHtml } from '../../shared/export/html'
import type { Printer } from './pdf'
import { toEpub } from '../../shared/export/epub'
import { toFb2 } from '../../shared/export/fb2'
import { toTxt } from '../../shared/export/txt'
import type { ProjectStore } from '../storage/project'
import { toDocx } from './docx'

export const EXT: Record<string, { ext: string; name: string }> = {
  docx: { ext: 'docx', name: 'Word document' },
  pdf: { ext: 'pdf', name: 'PDF' },
  epub: { ext: 'epub', name: 'EPUB e-book' },
  fb2: { ext: 'fb2', name: 'FictionBook e-book' },
  txt: { ext: 'txt', name: 'Plain text' }
}

/** Builds the manuscript from what is saved on disk (the caller flushes unsaved edits first). */
export async function buildManuscript(
  store: ProjectStore,
  req: ExportRequest
): Promise<{ ms: Manuscript; look: ResolvedLook }> {
  const prefs = { ...DEFAULT_EXPORT_PREFS, ...req.prefs }
  const selected = new Set(req.ids)
  const docs: Record<string, RichDoc> = {}
  for (const it of walk(store.binder.manuscript)) {
    if (!selected.has(it.id)) continue
    try {
      docs[it.id] = (await store.loadDoc(it.id)).content
    } catch {
      /* an item without a text file exports as empty */
    }
  }
  const ms = compile(store.manifest, store.binder.manuscript, selected, docs, prefs)
  return { ms, look: resolveLook(store.manifest, prefs, ms.author) }
}

export async function renderExport(
  store: ProjectStore,
  req: ExportRequest,
  pdf: PdfPrinter
): Promise<{ data: Uint8Array; words: number }> {
  const prefs = { ...DEFAULT_EXPORT_PREFS, ...req.prefs }
  const { ms, look } = await buildManuscript(store, req)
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
    case 'txt':
      data = new TextEncoder().encode(toTxt(ms, look, { titlePage: prefs.titlePage }))
      break
    default:
      throw new Error(`Unknown format: ${String(prefs.format)}`)
  }
  return { data, words: ms.words }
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
    file = await askPath(path.join(req.defaultDir || '', exportFileName(store.manifest.title, info.ext)), prefs.format)
    if (!file) return { ok: false, canceled: true }
  }
  if (!file.toLowerCase().endsWith('.' + info.ext)) file += '.' + info.ext
  try {
    await store.flush()
    const { data, words } = await renderExport(store, req, pdf)
    await writeExport(file, data)
    return { ok: true, path: file, words }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** Prints the chosen part of the manuscript, laid out exactly like the PDF export with the same options. */
export async function runPrint(store: ProjectStore, req: ExportRequest, printer: Printer): Promise<PrintResult> {
  const prefs = { ...DEFAULT_EXPORT_PREFS, ...req.prefs }
  try {
    await store.flush()
    const { ms, look } = await buildManuscript(store, req)
    const twoUp = prefs.layout === 'twoA5'
    const page = (twoUp ? a5Look(look) : look).page
    const paper = twoUp
      ? { widthMm: 210, heightMm: 297, landscape: true }
      : { widthMm: Math.min(page.widthMm, page.heightMm), heightMm: Math.max(page.widthMm, page.heightMm), landscape: page.widthMm > page.heightMm }
    const r = await printer(printHtml(ms, look, prefs), paper)
    return r.ok ? { ok: true, words: ms.words } : r
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
