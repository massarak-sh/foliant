import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { unzipSync } from 'fflate'
import type { BinderItem, CommentRecord, ImportReport, ItemKind, RichDoc, RichNode } from '../../shared/types'

export type { ImportReport }
import { newId } from '../../shared/binder'
import { rtfToNodes, rtfToPlainText } from '../../shared/import/rtf'
import { applyScrivenerStyles } from '../../shared/import/scrivStyles'
import { child, childrenNamed, childText, find, parseXml, type XmlEl } from '../../shared/import/xml'

/**
 * Reads a Scrivener project (.scriv folder, Scrivener 3 or 2, Windows or Mac) into a plan that
 * ProjectStore.importNew() writes as a new Foliant project. Nothing in the Scrivener project is
 * changed: it is only read.
 *
 *   Book.scriv/
 *     Book.scrivx                      the binder (XML)
 *     Files/Data/<UUID>/content.rtf    text            (Scrivener 3)
 *                       notes.rtf      document notes
 *                       synopsis.txt   synopsis (index card)
 *                       content.comments  linked comments and footnotes (XML with RTF inside)
 *     Files/Docs/<ID>.rtf, <ID>_notes.rtf, <ID>_synopsis.txt          (Scrivener 2)
 *     Snapshots/<UUID>.snapshots/index.xml + <date>.rtf
 */

export interface ImportedSnapshot {
  name: string
  created: string
  content: RichDoc
}

export interface ImportPlan {
  title: string
  author?: string
  manuscript: BinderItem[]
  trash: BinderItem[]
  docs: Map<string, RichDoc>
  notes: Map<string, RichDoc>
  projectNote?: RichDoc
  comments: Map<string, CommentRecord[]>
  snapshots: Map<string, ImportedSnapshot[]>
  report: ImportReport
}

const TEXT_TYPES = new Set(['Text', 'Folder', 'DraftFolder', 'ResearchFolder', 'TrashFolder', 'Root'])

/** "2023-04-01 10:22:33 +0200" (Scrivener) → ISO 8601. Falls back to `fallback`. */
export function scrivDate(s: string | undefined, fallback = new Date().toISOString()): string {
  if (!s) return fallback
  const m = /(\d{4})-(\d{2})-(\d{2})[ T_-]+(\d{2})[:.-](\d{2})[:.-](\d{2})\s*([+-]\d{2}):?(\d{2})?/.exec(s)
  if (m) {
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${m[7] ? `${m[7]}:${m[8] ?? '00'}` : 'Z'}`
    const d = new Date(iso)
    if (!Number.isNaN(d.getTime())) return d.toISOString()
  }
  const m2 = /(\d{4})-(\d{2})-(\d{2})[ T_-]+(\d{2})[:.-](\d{2})[:.-](\d{2})/.exec(s)
  if (m2) {
    const d = new Date(`${m2[1]}-${m2[2]}-${m2[3]}T${m2[4]}:${m2[5]}:${m2[6]}`)
    if (!Number.isNaN(d.getTime())) return d.toISOString()
  }
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString()
}

async function readMaybe(file: string, enc: BufferEncoding): Promise<string | null> {
  try {
    return await fs.readFile(file, enc)
  } catch {
    return null
  }
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isDirectory()
  } catch {
    return false
  }
}

/** Finds the .scrivx file for what the user picked: a .scriv folder, a folder holding one, or the .scrivx itself. */
export async function findScrivx(picked: string, depth = 3): Promise<string | null> {
  if (picked.toLowerCase().endsWith('.scrivx')) return picked
  if (!(await isDir(picked))) return null
  const entries = await fs.readdir(picked)
  const own = entries.find((f) => f.toLowerCase().endsWith('.scrivx'))
  if (own) return path.join(picked, own)
  if (depth <= 0) return null
  const subs = entries.filter((f) => f.toLowerCase().endsWith('.scriv'))
  for (const s of [...subs, ...entries.filter((f) => !subs.includes(f) && !f.startsWith('.'))]) {
    const p = path.join(picked, s)
    if (!(await isDir(p))) continue
    const found = await findScrivx(p, depth - 1)
    if (found) return found
  }
  return null
}

/**
 * Unpacks a Scrivener backup zip into a temporary folder (only the files the import reads, so big
 * research PDFs and pictures are not extracted). Returns the folder; the caller removes it.
 */
export async function unpackZip(zipFile: string): Promise<string> {
  const data = new Uint8Array(await fs.readFile(zipFile))
  const keep = /\.(scrivx|rtf|txt|xml|comments)$/i
  const files = unzipSync(data, { filter: (f) => keep.test(f.name) && !f.name.includes('..') })
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'foliant-scriv-'))
  for (const [name, bytes] of Object.entries(files)) {
    if (name.endsWith('/')) continue
    const dest = path.join(dir, ...name.split('/'))
    if (!dest.startsWith(dir + path.sep)) continue
    await fs.mkdir(path.dirname(dest), { recursive: true })
    await fs.writeFile(dest, bytes)
  }
  return dir
}

function rtfToNodesHasTags(nodes: RichNode[]): boolean {
  return JSON.stringify(nodes).includes('$Scr_')
}

function commentId(): string {
  return `c${Date.now().toString(36)}${randomBytes(4).toString('hex')}`
}

/** Text of all runs carrying the given comment mark (the "quote" of a comment). */
function quoteOf(nodes: RichNode[], id: string): string {
  let s = ''
  const visit = (ns: RichNode[] | undefined): void => {
    for (const n of ns ?? []) {
      if (n.type === 'text' && n.marks?.some((m) => m.type === 'comment' && m.attrs?.id === id)) s += n.text
      visit(n.content)
    }
  }
  visit(nodes)
  return s.trim()
}

function stripCommentMarks(nodes: RichNode[]): RichNode[] {
  return nodes.map((n) => {
    const out: RichNode = { ...n }
    if (n.marks) {
      const marks = n.marks.filter((m) => m.type !== 'comment')
      if (marks.length) out.marks = marks
      else delete out.marks
    }
    if (n.content) out.content = stripCommentMarks(n.content)
    return out
  })
}

const doc = (nodes: RichNode[]): RichDoc => ({ type: 'doc', content: nodes.length ? nodes : [{ type: 'paragraph' }] })

function wordsIn(nodes: RichNode[]): number {
  let n = 0
  const visit = (ns: RichNode[] | undefined): void => {
    for (const x of ns ?? []) {
      if (x.text) n += (x.text.match(/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu) ?? []).length
      visit(x.content)
    }
  }
  visit(nodes)
  return n
}

export async function readScrivener(picked: string): Promise<ImportPlan> {
  const scrivx = await findScrivx(picked)
  if (!scrivx) {
    throw new Error('This doesn’t look like a Scrivener project: no .scrivx file was found. Choose the folder that ends in .scriv.')
  }
  const root = path.dirname(scrivx)
  const xml = parseXml(await fs.readFile(scrivx, 'utf8'))
  const project = find(xml, 'ScrivenerProject') ?? xml
  const binderEl = child(project, 'Binder')
  if (!binderEl) throw new Error('The Scrivener project file has no binder.')

  // Status names ("First Draft", "Done"…) by id.
  const statuses = new Map<string, string>()
  for (const s of childrenNamed(child(child(project, 'StatusSettings'), 'StatusItems'), 'Status')) {
    if (s.attrs.ID) statuses.set(s.attrs.ID, s.text.trim())
  }
  const props = child(project, 'ProjectProperties')
  const title = childText(props, 'ProjectTitle') || path.basename(root).replace(/\.scriv$/i, '') || 'Imported project'
  const author = [childText(props, 'FullName'), childText(props, 'AbbreviatedName')].find(Boolean) ||
    [childText(props, 'FirstName'), childText(props, 'LastName')].filter(Boolean).join(' ') || undefined

  const v3 = await isDir(path.join(root, 'Files', 'Data'))

  // Scrivener 3 styles: names by id (Files/styles.xml); each document lists the ids it uses.
  const styleName = new Map<string, string>()
  const stylesXml = await readMaybe(path.join(root, 'Files', 'styles.xml'), 'utf8')
  if (stylesXml) {
    const visit = (el: XmlEl): void => {
      for (const c of el.children) {
        if (c.name === 'Style' && c.attrs.ID) styleName.set(c.attrs.ID, c.attrs.Name ?? '')
        else visit(c)
      }
    }
    visit(parseXml(stylesXml))
  }
  const docStyles = async (rtfFile: string): Promise<(string | undefined)[]> => {
    const list = await readMaybe(rtfFile.replace(/\.rtf$/i, '.styles'), 'utf8')
    return list ? list.trim().split(/\s*,\s*/).map((id) => styleName.get(id)) : []
  }
  /** RTF → nodes, with Scrivener's style tags turned into headings / quotes and removed. */
  const convertRtf = async (raw: string, rtfFile: string | null, opts?: Parameters<typeof rtfToNodes>[1]) => {
    const r = rtfToNodes(raw, opts)
    if (rtfToNodesHasTags(r.nodes)) r.nodes = applyScrivenerStyles(r.nodes, rtfFile ? await docStyles(rtfFile) : [])
    return r
  }
  const files = (id: string): { content: string; notes: string; synopsis: string; comments: string[] } =>
    v3
      ? {
          content: path.join(root, 'Files', 'Data', id, 'content.rtf'),
          notes: path.join(root, 'Files', 'Data', id, 'notes.rtf'),
          synopsis: path.join(root, 'Files', 'Data', id, 'synopsis.txt'),
          comments: [path.join(root, 'Files', 'Data', id, 'content.comments')]
        }
      : {
          content: path.join(root, 'Files', 'Docs', `${id}.rtf`),
          notes: path.join(root, 'Files', 'Docs', `${id}_notes.rtf`),
          synopsis: path.join(root, 'Files', 'Docs', `${id}_synopsis.txt`),
          comments: [path.join(root, 'Files', 'Docs', `${id}.comments`), path.join(root, 'Files', 'Docs', `${id}_comments.xml`)]
        }

  const report: ImportReport = { source: root, texts: 0, folders: 0, words: 0, snapshots: 0, notes: 0, comments: 0, skipped: [], problems: [] }
  const plan: ImportPlan = {
    title,
    author,
    manuscript: [],
    trash: [],
    docs: new Map(),
    notes: new Map(),
    comments: new Map(),
    snapshots: new Map(),
    report
  }

  /** Comment texts of one document, by Scrivener comment id. */
  const loadCommentTexts = async (paths: string[]): Promise<Map<string, { text: string; footnote: boolean }>> => {
    const out = new Map<string, { text: string; footnote: boolean }>()
    for (const p of paths) {
      const raw = await readMaybe(p, 'utf8')
      if (!raw) continue
      const x = parseXml(raw)
      const visit = (el: XmlEl): void => {
        for (const c of el.children) {
          if (c.name === 'Comment' && c.attrs.ID) {
            const body = c.text.trim() || c.children.map((k) => k.text).join('').trim()
            const text = body.startsWith('{\\rtf') ? rtfToPlainText(Buffer.from(body, 'utf8').toString('latin1')) : body
            out.set(c.attrs.ID, { text, footnote: /^yes$/i.test(c.attrs.Footnote ?? '') })
          } else visit(c)
        }
      }
      visit(x)
    }
    return out
  }

  const readText = async (
    scrivId: string,
    label: string,
    modified: string
  ): Promise<{ nodes: RichNode[]; comments: CommentRecord[] }> => {
    const f = files(scrivId)
    const rtf = await readMaybe(f.content, 'latin1')
    if (rtf === null) return { nodes: [], comments: [] }
    const idMap = new Map<string, string>()
    let r
    try {
      r = await convertRtf(rtf, f.content, {
        mapCommentId: (sid) => {
          let id = idMap.get(sid)
          if (!id) idMap.set(sid, (id = commentId()))
          return id
        },
        newId: commentId
      })
    } catch (e) {
      report.problems.push(`${label}: ${(e as Error).message}`)
      return { nodes: [], comments: [] }
    }
    const comments: CommentRecord[] = []
    if (idMap.size) {
      const texts = await loadCommentTexts(f.comments)
      for (const [sid, id] of idMap) {
        const c = texts.get(sid)
        const text = c ? (c.footnote ? `Footnote: ${c.text}` : c.text) : ''
        comments.push({ id, text, quote: quoteOf(r.nodes, id), created: modified, modified })
      }
    }
    for (const a of r.annotations) {
      comments.push({
        id: a.id,
        text: a.kind === 'footnote' ? `Footnote: ${a.text}` : a.text,
        quote: quoteOf(r.nodes, a.id),
        created: modified,
        modified
      })
    }
    return { nodes: r.nodes, comments }
  }

  const readSnapshots = async (scrivId: string, label: string): Promise<ImportedSnapshot[]> => {
    const dir = path.join(root, 'Snapshots', `${scrivId}.snapshots`)
    if (!(await isDir(dir))) return []
    const list: { file: string; name: string; created: string }[] = []
    const indexRaw = await readMaybe(path.join(dir, 'index.xml'), 'utf8')
    if (indexRaw) {
      const visit = (el: XmlEl): void => {
        for (const c of el.children) {
          const fileName = childText(c, 'Filename') || c.attrs.Filename || c.attrs.File
          if (fileName) {
            const date = c.attrs.Date || childText(c, 'Date')
            list.push({ file: fileName, name: childText(c, 'Title') || c.attrs.Title || '', created: scrivDate(date || fileName) })
          } else visit(c)
        }
      }
      visit(parseXml(indexRaw))
    }
    if (!list.length) {
      for (const f of (await fs.readdir(dir)).filter((x) => x.toLowerCase().endsWith('.rtf'))) {
        list.push({ file: f, name: '', created: scrivDate(f.replace(/\.rtf$/i, '')) })
      }
    }
    const out: ImportedSnapshot[] = []
    for (const s of list) {
      const raw = await readMaybe(path.join(dir, path.basename(s.file)), 'latin1')
      if (raw === null) continue
      try {
        const nodes = stripCommentMarks((await convertRtf(raw, null)).nodes)
        out.push({ name: s.name || 'Snapshot from Scrivener', created: s.created, content: doc(nodes) })
      } catch (e) {
        report.problems.push(`${label} (snapshot): ${(e as Error).message}`)
      }
    }
    return out
  }

  /** Converts one Scrivener binder item (and its children). Returns null for non-text items. */
  const convert = async (el: XmlEl, ctx: { excluded: boolean; depth: number }): Promise<BinderItem | null> => {
    const type = el.attrs.Type ?? 'Text'
    const scrivId = el.attrs.UUID ?? el.attrs.ID
    const itemTitle = childText(el, 'Title') || 'Untitled'
    if (!TEXT_TYPES.has(type) || !scrivId) {
      report.skipped.push(itemTitle)
      return null
    }
    const meta = child(el, 'MetaData')
    const created = scrivDate(el.attrs.Created)
    const modified = scrivDate(el.attrs.Modified, created)
    const children: BinderItem[] = []
    for (const c of childrenNamed(child(el, 'Children'), 'BinderItem')) {
      const it = await convert(c, { excluded: ctx.excluded, depth: ctx.depth + 1 })
      if (it) children.push(it)
    }
    const isFolder = type !== 'Text'
    const kind: ItemKind = isFolder
      ? children.some((c) => c.kind === 'chapter' || c.kind === 'part' || c.kind === 'folder') ? 'part' : 'chapter'
      : children.length ? 'chapter' : 'scene'
    const id = newId()
    const item: BinderItem = { id, kind, title: itemTitle, children, created, modified }
    const include = childText(meta, 'IncludeInCompile')
    if (ctx.excluded || /^no$/i.test(include)) item.includeInExport = false
    const status = statuses.get(childText(meta, 'StatusID'))
    if (status && !/^no status$/i.test(status)) item.status = status
    const f = files(scrivId)
    const synopsis = (await readMaybe(f.synopsis, 'utf8'))?.trim()
    if (synopsis) item.synopsis = synopsis

    const { nodes, comments } = await readText(scrivId, itemTitle, modified)
    if (nodes.length) {
      plan.docs.set(id, doc(nodes))
      report.words += wordsIn(nodes)
    }
    if (comments.length) {
      plan.comments.set(id, comments)
      report.comments += comments.length
    }
    const notesRtf = await readMaybe(f.notes, 'latin1')
    if (notesRtf) {
      try {
        const nn = stripCommentMarks((await convertRtf(notesRtf, f.notes)).nodes)
        if (nn.some((p) => p.content?.length)) {
          plan.notes.set(id, doc(nn))
          report.notes++
        }
      } catch (e) {
        report.problems.push(`${itemTitle} (notes): ${(e as Error).message}`)
      }
    }
    const snaps = await readSnapshots(scrivId, itemTitle)
    if (snaps.length) {
      plan.snapshots.set(id, snaps)
      report.snapshots += snaps.length
    }
    if (isFolder) report.folders++
    else report.texts++
    return item
  }

  const top = childrenNamed(binderEl, 'BinderItem')
  for (const el of top) {
    const type = el.attrs.Type
    const kids = childrenNamed(child(el, 'Children'), 'BinderItem')
    if (type === 'DraftFolder') {
      for (const c of kids) {
        const it = await convert(c, { excluded: false, depth: 0 })
        if (it) plan.manuscript.push(it)
      }
    } else if (type === 'TrashFolder') {
      for (const c of kids) {
        const it = await convert(c, { excluded: true, depth: 0 })
        if (it) plan.trash.push(it)
      }
    } else {
      // Research, character sheets, places… go into a folder at the end of the binder, left out of export.
      const it = await convert(el, { excluded: true, depth: 0 })
      if (it) {
        if (type !== 'Text') it.kind = 'folder'
        plan.manuscript.push(it)
      }
    }
  }

  // Project notes (Scrivener 3 keeps them in Files/ProjectNotes/<UUID>.rtf).
  const pnDir = path.join(root, 'Files', 'ProjectNotes')
  if (await isDir(pnDir)) {
    const all: RichNode[] = []
    for (const f of (await fs.readdir(pnDir)).filter((x) => x.toLowerCase().endsWith('.rtf')).sort()) {
      const raw = await readMaybe(path.join(pnDir, f), 'latin1')
      if (!raw) continue
      try {
        const nodes = stripCommentMarks((await convertRtf(raw, null)).nodes)
        if (!nodes.length) continue
        if (all.length) all.push({ type: 'horizontalRule' })
        all.push(...nodes)
      } catch {
        /* skip unreadable */
      }
    }
    if (all.length) plan.projectNote = doc(all)
  }

  if (!plan.manuscript.length && !plan.trash.length) throw new Error('No text documents were found in this Scrivener project.')
  return plan
}
