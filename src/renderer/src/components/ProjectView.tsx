import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Editor as TipTap } from '@tiptap/react'
import type { BinderFile, DayStats, Manifest, OpenedProject, RichDoc, SaveResult } from '../../../shared/types'
import { findItem, manuscriptOrder, manuscriptWords, walk } from '../../../shared/binder'
import { dayKey } from '../../../shared/text'
import { api } from '../api'
import { cleanError } from '../App'
import { Binder, smartAdd } from './Binder'
import { Editor, type EditorHandle, type SaveStatus } from './Editor'
import { Toolbar } from './Toolbar'
import { SnapshotsPanel, formatWhen } from './Snapshots'
import { SettingsDialog, type SettingsTab } from './SettingsDialog'
import { baseId, docKey, keyLang, languageName, PRIMARY, translations } from '../../../shared/translation'
import { updateItem } from '../../../shared/binder'
import { ExportDialog } from './ExportDialog'
import { Icon } from './Icon'
import { flushAll } from '../flush'
import { useBackupStatus } from '../backupStatus'
import { useComments } from '../comments'
import { CommentsPanel } from './CommentsPanel'
import { NotesPanel } from './NotesPanel'
import { StatsDialog } from './StatsDialog'
import { newCommentId } from '../editor/comments'

interface Props {
  project: OpenedProject
  visible: boolean
  onTitle: (t: string) => void
  /** Open another project in a new tab (e.g. a restored backup). */
  onOpenProject: (p: OpenedProject) => void
}

type SideTab = 'comments' | 'notes' | 'snapshots'

const pref = <T,>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(key)
    return v === null ? fallback : (JSON.parse(v) as T)
  } catch {
    return fallback
  }
}
const setPref = (key: string, v: unknown): void => {
  try {
    localStorage.setItem(key, JSON.stringify(v))
  } catch {
    /* ignore */
  }
}

export function ProjectView({ project, visible, onTitle, onOpenProject }: Props): React.JSX.Element {
  const path = project.path
  const [binder, setBinder] = useState<BinderFile>(project.binder)
  const [manifest, setManifest] = useState<Manifest>(project.manifest)
  const [counts, setCounts] = useState(project.counts)
  const [today, setToday] = useState<DayStats>(project.stats.days[dayKey()] ?? { added: 0, removed: 0, total: 0 })
  const [session, setSession] = useState({ added: 0, removed: 0 })
  const [selected, setSelected] = useState<string | null>(() => {
    const last = pref<string | null>(`foliant:last:${path}`, null)
    if (last && findItem(project.binder, last)) return last
    return manuscriptOrder(project.binder).find((i) => i.kind === 'scene')?.id ?? project.binder.manuscript[0]?.id ?? null
  })
  /** The documents shown: one scene, or a chapter with all its scenes one after another. */
  const [docs, setDocs] = useState<{ id: string; content: RichDoc }[] | null>(null)
  const [status, setStatus] = useState<SaveStatus>({ state: 'saved', at: '' })
  const [liveMap, setLiveMap] = useState<Record<string, { words: number; chars: number }>>({})
  /** The scene the cursor is in (in a chapter view); snapshots, comments and the toolbar work on it. */
  const [focusDoc, setFocusDocState] = useState<string | null>(null)
  const focusRef = useRef<string | null>(null)
  const setFocusDoc = (id: string | null): void => {
    focusRef.current = id
    setFocusDocState(id)
  }
  const [pageCounts, setPageCounts] = useState<Record<string, number>>({})
  /** Resolved/deleted comment ids per scene, so their highlight stays hidden in a chapter view. */
  const [hiddenByDoc, setHiddenByDoc] = useState<Record<string, string[]>>({})
  const [sideOpen, setSideOpen] = useState<boolean>(() => pref('foliant:sideOpen', true))
  const [sideTab, setSideTab] = useState<SideTab>(() => {
    const t = pref<string>('foliant:sideTab', 'snapshots')
    return t === 'comments' || t === 'notes' ? t : 'snapshots'
  })
  const showSide = (tab: SideTab | null): void => {
    if (tab) {
      setSideTab(tab)
      setPref('foliant:sideTab', tab)
    }
    setSideOpen(tab !== null)
    setPref('foliant:sideOpen', tab !== null)
  }
  const [snapVersion, setSnapVersion] = useState(0)
  const [recovered, setRecovered] = useState<string[]>(project.recovered)
  const [toast, setToast] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState<false | SettingsTab>(false)
  const [imported, setImported] = useState(project.imported ?? null)
  const [upgraded, setUpgraded] = useState(project.upgraded ?? null)
  /** The translation shown side by side with the original (a language code), or none. */
  const [transLangRaw, setTransLangRaw] = useState<string | null>(() => pref<string | null>(`foliant:trans:${path}`, null))
  const transLang = transLangRaw && transLangRaw !== PRIMARY && manifest.languages.some((l) => l.code === transLangRaw) ? transLangRaw : null
  const [tdocs, setTdocs] = useState<Record<string, RichDoc> | null>(null)
  /** Export dialog: false = closed, null = whole manuscript, id = start with that binder item. */
  const [exportOpen, setExportOpen] = useState<false | null | string>(false)
  const [statsOpen, setStatsOpen] = useState(false)
  const [selWords, setSelWords] = useState(0)
  const [notesScope, setNotesScope] = useState<'item' | 'project'>(() => pref('foliant:notesScope', 'item'))
  const comments = useComments(path, focusDoc)
  const [activeComment, setActiveComment] = useState<string | null>(null)
  const [focusComment, setFocusComment] = useState<string | null>(null)
  const clearFocusComment = useCallback(() => setFocusComment(null), [])
  const [zoom, setZoom] = useState<number>(() => pref('foliant:zoom2', 0))
  const [editor, setEditor] = useState<TipTap | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const handles = useRef(new Map<string, EditorHandle>())
  const handleRefs = useRef(new Map<string, (h: EditorHandle | null) => void>())
  const handleRefFor = (id: string): ((h: EditorHandle | null) => void) => {
    let fn = handleRefs.current.get(id)
    if (!fn) {
      fn = (h) => {
        if (h) handles.current.set(id, h)
        else handles.current.delete(id)
      }
      handleRefs.current.set(id, fn)
    }
    return fn
  }
  /** The editor the cursor is in. */
  const handle = useMemo(() => ({
    get current(): EditorHandle | null {
      return focusRef.current ? handles.current.get(focusRef.current) ?? null : null
    }
  }), [])
  const loadSeq = useRef(0)
  const [scrollW, setScrollW] = useState(0)
  const multiScroll = useRef<HTMLDivElement | null>(null)
  const multiRef = useCallback((el: HTMLDivElement | null) => {
    multiScroll.current = el
    if (!el) return
    const ro = new ResizeObserver(() => setScrollW(el.clientWidth))
    ro.observe(el)
    setScrollW(el.clientWidth)
  }, [])

  const showToast = (t: string): void => {
    setToast(t)
    setTimeout(() => setToast((cur) => (cur === t ? null : cur)), 2600)
  }

  // Clicking a chapter (or anything with items inside) shows its own text, if it has any, and then
  // every scene inside it, one after another.
  const selItem = selected ? findItem(binder, selected) : undefined
  const viewIds = useMemo(() => {
    if (!selItem) return []
    if (!selItem.children.length) return [selItem.id]
    const inside = [...walk(selItem.children)].map((i) => i.id)
    return (counts[selItem.id]?.words ?? 0) > 0 ? [selItem.id, ...inside] : inside
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selItem, (counts[selItem?.id ?? '']?.words ?? 0) > 0])
  const viewKey = viewIds.join(',')
  const multi = !!selItem && selItem.children.length > 0

  // Load the documents to show.
  useEffect(() => {
    if (!selected) {
      setDocs(null)
      return
    }
    setPref(`foliant:last:${path}`, selected)
    const ids = viewKey ? viewKey.split(',') : []
    const seq = ++loadSeq.current
    setLoadError(null)
    const cur = focusRef.current
    if (!cur || !ids.includes(baseId(cur)) || (keyLang(cur) !== PRIMARY && keyLang(cur) !== transLang)) setFocusDoc(ids[0] ?? null)
    const keys = transLang ? ids.map((id) => docKey(id, transLang)) : []
    Promise.all([...ids, ...keys].map((id) => api().loadDoc(path, id)))
      .then((all) => {
        if (seq !== loadSeq.current) return
        const list = all.slice(0, ids.length)
        const tlist = all.slice(ids.length)
        setDocs(list.map((d) => ({ id: d.id, content: d.content })))
        setTdocs(transLang ? Object.fromEntries(tlist.map((d) => [d.id, d.content])) : null)
        setLiveMap(Object.fromEntries(all.map((d) => [d.id, { words: d.words, chars: d.chars }])))
        const newest = all.map((d) => d.modified).filter(Boolean).sort().pop()
        setStatus({ state: 'saved', at: newest ?? '' })
      })
      .catch((e) => seq === loadSeq.current && setLoadError(cleanError(e)))
    // Which comments are resolved, so they stay unhighlighted in every scene of the view.
    if (ids.length > 1 || keys.length) {
      void Promise.all([...ids, ...keys].map((id) => api().loadComments(path, id).catch(() => null))).then((files) => {
        if (seq !== loadSeq.current) return
        const out: Record<string, string[]> = {}
        for (const f of files) if (f) out[f.docId] = f.comments.filter((c) => c.resolved || c.deleted).map((c) => c.id)
        setHiddenByDoc(out)
      })
    }
  }, [path, selected, viewKey, transLang])

  const chooseTranslation = async (code: string): Promise<void> => {
    if (code === '__add') {
      setSettingsOpen('languages')
      return
    }
    await flushAll()
    await comments.flush()
    setPageCounts({})
    setActiveComment(null)
    const next = code || null
    setTransLangRaw(next)
    setPref(`foliant:trans:${path}`, next)
  }

  const renameTranslated = (id: string, lang: string, title: string): void => {
    const it = findItem(binder, id)
    if (!it) return
    changeBinder(updateItem(binder, id, { titles: { ...it.titles, [lang]: title } }))
  }

  const select = useCallback(async (id: string) => {
    if (id === selected) return
    await flushAll()
    await comments.flush()
    setFocusDoc(null)
    setPageCounts({})
    setActiveComment(null)
    setSelWords(0)
    setSelected(id)
  }, [selected, comments])

  const changeBinder = useCallback(
    (b: BinderFile, newSelection?: string) => {
      setBinder(b)
      void api()
        .saveBinder(path, b)
        .catch((e) => setStatus({ state: 'error', message: `Binder not saved: ${cleanError(e)}` }))
      if (newSelection) void select(newSelection)
    },
    [path, select]
  )

  const onSaved = useCallback((r: SaveResult, docId: string) => {
    setToday(r.today)
    setSession(r.session)
    setCounts((c) => ({ ...c, [docId]: { words: r.words, chars: r.chars } }))
  }, [])

  const takeSnapshot = async (): Promise<void> => {
    if (!focusDoc) return
    await handle.current?.flush()
    const now = new Date()
    const name = `Snapshot ${now.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    try {
      await api().createSnapshot(path, focusDoc, name)
      setSnapVersion((v) => v + 1)
      showSide('snapshots')
      showToast('Snapshot taken')
    } catch (e) {
      showToast(`Snapshot failed: ${cleanError(e)}`)
    }
  }

  const restore = async (snapId: string): Promise<void> => {
    if (!focusDoc) return
    await handle.current?.flush()
    try {
      const { doc: d, result } = await api().restoreSnapshot(path, focusDoc, snapId)
      handle.current?.replace(d.content)
      onSaved(result, focusDoc)
      setStatus({ state: 'saved', at: result.savedAt! })
      setSnapVersion((v) => v + 1)
      showToast('Snapshot restored')
    } catch (e) {
      showToast(`Restore failed: ${cleanError(e)}`)
    }
  }

  const addComment = (): void => {
    const ed = handle.current?.editor
    const type = ed?.schema.marks.comment
    if (!ed || !type || !comments.file || !focusDoc || comments.file.docId !== focusDoc) return
    const { from, to, empty } = ed.state.selection
    if (empty) {
      showToast('Select the text you want to comment on first')
      return
    }
    const id = newCommentId()
    const at = new Date().toISOString()
    comments.update((list) => [...list, { id, text: '', quote: ed.state.doc.textBetween(from, to, ' ', ' '), created: at, modified: at }])
    ed.view.dispatch(ed.state.tr.addMark(from, to, type.create({ id })))
    setActiveComment(id)
    setFocusComment(id)
    showSide('comments')
  }

  const saveAll = async (): Promise<void> => {
    try {
      await handle.current?.flush()
      await flushAll()
      await api().flushProject(path)
      showToast('Everything is saved')
    } catch (e) {
      showToast(`Not saved: ${cleanError(e)}`)
    }
  }

  // Keyboard shortcuts (only for the visible project).
  useEffect(() => {
    if (!visible) return
    const onKey = (e: KeyboardEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return
      if (e.altKey && e.code === 'KeyM') {
        e.preventDefault()
        addComment()
      } else if (e.altKey) {
        return
      } else if (e.key === '5') {
        e.preventDefault()
        void takeSnapshot()
      } else if (e.key.toLowerCase() === 's' && !e.shiftKey) {
        e.preventDefault()
        void saveAll()
      } else if (e.key.toLowerCase() === 'n' && !e.shiftKey) {
        e.preventDefault()
        const r = smartAdd(binder, 'scene', selected)
        changeBinder(r.binder, r.id)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const saveSettings = async (m: Manifest): Promise<void> => {
    setManifest(m)
    onTitle(m.title)
    await api().saveManifest(path, m)
  }

  const emptyTrash = async (): Promise<void> => {
    const n = binder.trash.length
    if (!window.confirm(`Permanently delete ${n} item${n === 1 ? '' : 's'} in the trash? (A last copy is kept in the project's backup folder.)`)) return
    const b = await api().emptyTrash(path)
    setBinder(b)
  }

  const item = selected ? findItem(binder, selected) : undefined
  const focusItem = focusDoc ? findItem(binder, baseId(focusDoc)) : undefined
  const focusLang = focusDoc ? keyLang(focusDoc) : PRIMARY
  const focusTitle = focusItem ? (focusLang !== PRIMARY ? `${focusItem.title} · ${languageName(manifest.languages, focusLang)}` : focusItem.title) : ''
  const langs = translations(manifest.languages)
  const transLive = transLang
    ? viewIds.reduce((n, id) => n + ((liveMap[docKey(id, transLang)] ?? counts[docKey(id, transLang)])?.words ?? 0), 0)
    : 0
  const live = viewIds.length
    ? viewIds.reduce((acc, id) => {
        const c = liveMap[id] ?? counts[id]
        return { words: acc.words + (c?.words ?? 0), chars: acc.chars + (c?.chars ?? 0) }
      }, { words: 0, chars: 0 })
    : null

  const renderEditor = (
    d: { id: string; content: RichDoc },
    extra: { embeddedWidth?: number; firstPage?: number; onPageCount?: (n: number) => void }
  ): React.JSX.Element => (
    <Editor
      key={d.id}
      projectPath={path}
      docId={d.id}
      initial={d.content}
      style={manifest.settings.text}
      page={manifest.settings.page}
      zoom={zoom}
      handleRef={handleRefFor(d.id)}
      onEditor={(e) => {
        if (d.id === focusRef.current) setEditor(e)
      }}
      onFocus={() => {
        if (focusRef.current !== d.id) {
          void comments.flush()
          setActiveComment(null)
          setFocusDoc(d.id)
        }
        setEditor(handles.current.get(d.id)?.editor ?? null)
      }}
      onSaved={onSaved}
      onStatus={setStatus}
      onLiveCounts={(words, chars) => setLiveMap((m) => ({ ...m, [d.id]: { words, chars } }))}
      onSelectionWords={setSelWords}
      onCommentClick={(ids) => {
        setActiveComment(ids[0])
        showSide('comments')
      }}
      hiddenComments={
        d.id === focusDoc && comments.file?.docId === d.id
          ? comments.file.comments.filter((c) => c.resolved || c.deleted).map((c) => c.id)
          : hiddenByDoc[d.id] ?? []
      }
      activeComment={d.id === focusDoc ? activeComment : null}
      {...extra}
    />
  )
  const total = manuscriptWords(binder, counts)
  const goal = manifest.settings.dailyGoal
  const net = today.added - today.removed

  return (
    <div className="project">
      <Binder
        binder={binder}
        counts={counts}
        selected={selected}
        onSelect={(id) => void select(id)}
        onChange={changeBinder}
        onEmptyTrash={() => void emptyTrash()}
        onQuickRef={(id) => {
          void handle.current?.flush().then(() => api().openQuickRef(path, id))
        }}
        onExport={(id) => setExportOpen(id)}
      />
      <main className="center-pane">
        {recovered.length > 0 && (
          <div className="banner info" data-testid="recovered-banner">
            <Icon name="check" /> Foliant recovered unsaved changes after an unexpected shutdown in:{' '}
            {recovered.map((id) => findItem(binder, id)?.title ?? 'an item').join(', ')}. Nothing was lost.
            <button className="icon-btn subtle" onClick={() => setRecovered([])} aria-label="Dismiss">
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        {upgraded && (
          <div className="banner info" data-testid="upgrade-banner">
            <Icon name="check" />
            <div className="grow">
              This version of Foliant updated how the project is stored. All your text, snapshots and settings were kept, and a
              copy of the project exactly as it was before was saved first.
            </div>
            <button className="btn small" onClick={() => void api().showBackupFile(upgraded.safetyCopy)} title={upgraded.safetyCopy}>
              Show the copy
            </button>
            <button className="icon-btn subtle" onClick={() => setUpgraded(null)} aria-label="Dismiss">
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        {imported && (
          <div className="banner info import-report" data-testid="import-banner">
            <Icon name="check" />
            <div className="grow">
              Imported from Scrivener: {plural(imported.texts, 'document')} in {plural(imported.folders, 'folder')},{' '}
              {plural(imported.words, 'word')}, {plural(imported.snapshots, 'snapshot')}, {plural(imported.notes, 'note')} and{' '}
              {plural(imported.comments, 'comment')}. Your Scrivener project was not changed.
              {imported.skipped.length > 0 && (
                <div className="muted">
                  Not brought over (pictures, PDFs and other files that aren't text): {imported.skipped.slice(0, 8).join(', ')}
                  {imported.skipped.length > 8 ? ` and ${imported.skipped.length - 8} more` : ''}.
                </div>
              )}
              {imported.problems.length > 0 && (
                <div>
                  Couldn't read:
                  <ul>
                    {imported.problems.slice(0, 6).map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            <button className="icon-btn subtle" onClick={() => setImported(null)} aria-label="Dismiss">
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        <Toolbar editor={editor} zoom={zoom} onZoom={(z) => { setZoom(z); setPref('foliant:zoom2', z) }} onComment={addComment} />
        <div className="doc-title-row">
          <span className="doc-title" data-testid="doc-title">
            {item?.title ?? ''}
            {multi && <span className="muted"> · {viewIds.length} {viewIds.length === 1 ? 'item' : 'items'}, one after another</span>}
          </span>
          <span className="grow" />
          <label className={`lang-pick ${transLang ? 'on' : ''}`} title="Write a translation side by side with the original">
            <Icon name="translate" />
            <select className="tool-select" value={transLang ?? ''} onChange={(e) => void chooseTranslation(e.target.value)} data-testid="lang-select">
              <option value="">{langs.length ? 'No translation' : 'Translation'}</option>
              {langs.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name} side by side
                </option>
              ))}
              <option value="__add">Add a language…</option>
            </select>
          </label>
          {!sideOpen && (
            <button className="tool" onClick={() => showSide(sideTab)} title="Show the sidebar (comments, notes, snapshots)" data-testid="open-sidebar">
              <Icon name="sidebar" />
            </button>
          )}
          <button className="tool" onClick={() => setStatsOpen(true)} title="Statistics: word counts over time, sessions, chapters" data-testid="open-stats">
            <Icon name="chart" />
          </button>
          <button className="tool" onClick={() => setExportOpen(null)} title="Export to Word, PDF, EPUB or FB2" data-testid="open-export">
            <Icon name="export" />
          </button>
          <button className="tool wide" onClick={() => void saveAll()} title="Save everything now (Ctrl+S). Foliant also saves by itself as you type." data-testid="save-project">
            <Icon name="save" /> Save
          </button>
          <button className="tool" onClick={() => setSettingsOpen('writing')} title="Project settings: text style, page, goal, backups" data-testid="open-settings">
            <Icon name="settings" />
          </button>
        </div>
        {loadError && <div className="banner error">Couldn't open this item: {loadError}</div>}
        {docs && item && docs.length > 0 && docs.map((d) => d.id).join(',') === viewKey && (!transLang || tdocs) ? (
          transLang && tdocs ? (
            <div className="editor-scroll multi" ref={multiRef} data-testid="side-by-side">
              {docs.map((d, i) => {
                const it = findItem(binder, d.id)
                const key = docKey(d.id, transLang)
                const half = Math.max(240, (scrollW - 18) / 2)
                const before = docs.slice(0, i)
                const firstO = 1 + before.reduce((n, x) => n + (pageCounts[x.id] ?? 1), 0)
                const firstT = 1 + before.reduce((n, x) => n + (pageCounts[docKey(x.id, transLang)] ?? 1), 0)
                const pc = (k: string) => (n: number) => setPageCounts((c) => (c[k] === n ? c : { ...c, [k]: n }))
                return (
                  <div key={d.id} className="pair-row">
                    <section className={`pair-col ${focusDoc === d.id ? 'focused' : ''}`}>
                      <span className="lang-tag">{languageName(manifest.languages, PRIMARY)}</span>
                      <button className="part-title" onClick={() => void select(d.id)} title={multi ? 'Open only this item' : undefined}>
                        {it?.title ?? ''}
                      </button>
                      {renderEditor(d, { embeddedWidth: half, firstPage: firstO, onPageCount: pc(d.id) })}
                    </section>
                    <section className={`pair-col ${focusDoc === key ? 'focused' : ''}`} data-testid="translation-col">
                      <span className="lang-tag">{languageName(manifest.languages, transLang)}</span>
                      <input
                        className="trans-title"
                        value={it?.titles?.[transLang] ?? ''}
                        placeholder={`${it?.title ?? ''} (title in ${languageName(manifest.languages, transLang)})`}
                        onChange={(e) => renameTranslated(d.id, transLang, e.target.value)}
                        aria-label="Translated title"
                        data-testid="trans-title"
                      />
                      {renderEditor({ id: key, content: tdocs[key] ?? { type: 'doc', content: [{ type: 'paragraph' }] } }, { embeddedWidth: half, firstPage: firstT, onPageCount: pc(key) })}
                    </section>
                  </div>
                )
              })}
            </div>
          ) : multi ? (
            <div className="editor-scroll multi" ref={multiRef} data-testid="chapter-view">
              {docs.map((d, i) => {
                const it = findItem(binder, d.id)
                const firstPage = 1 + docs.slice(0, i).reduce((n, x) => n + (pageCounts[x.id] ?? 1), 0)
                return (
                  <section key={d.id} className={`chapter-part ${focusDoc === d.id ? 'focused' : ''}`}>
                    <button className="part-title" onClick={() => void select(d.id)} title="Open only this item">
                      {it?.title ?? ''}
                    </button>
                    {renderEditor(d, { embeddedWidth: scrollW, firstPage, onPageCount: (n: number) => setPageCounts((c) => (c[d.id] === n ? c : { ...c, [d.id]: n })) })}
                  </section>
                )
              })}
            </div>
          ) : (
            renderEditor(docs[0], {})
          )
        ) : (
          <div className="empty-center muted">{selected ? (loadError ? '' : multi && viewIds.length === 0 ? 'Nothing inside yet.' : 'Opening…') : 'Select or create a scene in the binder.'}</div>
        )}
        <footer className="statusbar">
          <span data-testid="doc-count" title={live ? `${live.words.toLocaleString()} words, ${live.chars.toLocaleString()} characters with spaces${multi ? ' (all items shown)' : ''}` : undefined}>
            {selWords > 0 ? `${selWords.toLocaleString()} of ` : ''}
            {live ? `${live.words.toLocaleString()} words · ${live.chars.toLocaleString()} chars` : ''}
            {transLang ? ` · ${languageName(manifest.languages, transLang)}: ${transLive.toLocaleString()} words` : ''}
          </span>
          <span className="sb-sep" />
          <button className="sb-btn sb-shrink" onClick={() => setStatsOpen(true)} title="Words in the whole manuscript (not counting the trash). Click for statistics.">
            Manuscript: {total.toLocaleString()} words
          </button>
          <span className="sb-sep" />
          <button className="sb-btn today" onClick={() => setStatsOpen(true)} title="Words written and cut today, in all scenes. Click for statistics." data-testid="today-count">
            Today: <span className="plus">+{today.added.toLocaleString()}</span> <span className="minus">−{today.removed.toLocaleString()}</span>{' '}
            <b>({net >= 0 ? '+' : '−'}{Math.abs(net).toLocaleString()} net)</b>
          </button>
          <span className="sb-sep" />
          <button className="sb-btn" onClick={() => setStatsOpen(true)} title="Since you opened this project. Click for statistics." data-testid="session-count">
            Session: <span className="plus">+{session.added.toLocaleString()}</span> <span className="minus">−{session.removed.toLocaleString()}</span>{' '}
            ({session.added - session.removed >= 0 ? '+' : '−'}{Math.abs(session.added - session.removed).toLocaleString()} net)
          </button>
          {goal > 0 && (
            <>
              <span className="sb-sep" />
              <span className="goal" title={`Daily goal: ${goal} words`}>
                <span className="goal-bar">
                  <span style={{ width: `${Math.min(100, (Math.max(0, net) / goal) * 100)}%` }} />
                </span>
                {Math.max(0, net).toLocaleString()} / {goal.toLocaleString()}
              </span>
            </>
          )}
          <span className="grow" />
          <BackupIndicator path={path} onClick={() => setSettingsOpen('backups')} />
          <span className="sb-sep" />
          <SaveIndicator status={status} />
        </footer>
      </main>
      {sideOpen && (
        <aside className="side">
          <div className="side-head">
            <div className="segmented" role="tablist">
              <button role="tab" aria-selected={sideTab === 'comments'} className={sideTab === 'comments' ? 'on' : ''} onClick={() => showSide('comments')} data-testid="tab-comments">
                Comments
              </button>
              <button role="tab" aria-selected={sideTab === 'notes'} className={sideTab === 'notes' ? 'on' : ''} onClick={() => showSide('notes')} data-testid="tab-notes">
                Notes
              </button>
              <button role="tab" aria-selected={sideTab === 'snapshots'} className={sideTab === 'snapshots' ? 'on' : ''} onClick={() => showSide('snapshots')} data-testid="tab-snapshots">
                Snapshots
              </button>
            </div>
            <button className="icon-btn subtle" onClick={() => showSide(null)} title="Hide the sidebar" aria-label="Hide the sidebar">
              <Icon name="sidebar" />
            </button>
          </div>
          {sideTab === 'comments' && focusDoc && focusItem && (
            <CommentsPanel
              editor={editor}
              docTitle={focusTitle}
              comments={comments.file?.docId === focusDoc ? comments.file.comments : null}
              update={comments.update}
              active={activeComment}
              onActive={setActiveComment}
              focusId={focusComment}
              onFocused={clearFocusComment}
              onAdd={addComment}
              ready={!!editor && handles.current.get(focusDoc)?.editor === editor && comments.file?.docId === focusDoc}
            />
          )}
          {sideTab === 'notes' && (
            <NotesPanel
              projectPath={path}
              itemId={selected}
              itemTitle={item?.title ?? ''}
              scope={notesScope}
              onScope={(s) => {
                setNotesScope(s)
                setPref('foliant:notesScope', s)
              }}
            />
          )}
          {sideTab === 'snapshots' && focusDoc && focusItem && (
            <SnapshotsPanel
              projectPath={path}
              docId={focusDoc}
              docTitle={focusTitle}
              version={snapVersion}
              getCurrent={() => (handle.current?.editor?.getJSON() as RichDoc) ?? null}
              onTake={() => void takeSnapshot()}
              onRestore={restore}
            />
          )}
        </aside>
      )}
      {exportOpen !== false && (
        <ExportDialog
          path={path}
          manifest={manifest}
          binder={binder}
          counts={counts}
          startWith={exportOpen}
          flush={async () => {
            await handle.current?.flush()
            await flushAll()
          }}
          onSavePrefs={(prefs) => saveSettings({ ...manifest, export: prefs })}
          onClose={() => setExportOpen(false)}
        />
      )}
      {settingsOpen && (
        <SettingsDialog
          manifest={manifest}
          path={path}
          initialTab={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          onSave={saveSettings}
          onRestored={onOpenProject}
        />
      )}
      {statsOpen && (
        <StatsDialog projectPath={path} binder={binder} counts={counts} goal={goal} session={session} onClose={() => setStatsOpen(false)} />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

const plural = (n: number, word: string): string => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`

function BackupIndicator({ path, onClick }: { path: string; onClick: () => void }): React.JSX.Element {
  const st = useBackupStatus()
  const p = st?.projects[path]
  const drive = st?.drive
  let text = 'Backups'
  let title = 'Backups and Google Drive'
  let warn = false
  if (p?.running) text = 'Backing up…'
  else if (p?.lastError) {
    text = 'Backup failed'
    title = p.lastError
    warn = true
  } else if (p?.lastBackup) {
    text = `Backed up ${formatWhen(p.lastBackup).replace(/^Today, /, '')}`
    title = `Last backup: ${formatWhen(p.lastBackup)}`
  }
  if (drive?.state === 'needs-sign-in') {
    text += ' · Drive: sign in'
    title = drive.message
    warn = true
  } else if (drive?.state === 'connected' && p?.lastBackup) {
    text += p.uploaded ? ' · Drive ✓' : ' · Drive…'
    if (!p.uploaded && st?.lastUploadError) title = `Upload to Drive failed, will retry: ${st.lastUploadError}`
  }
  return (
    <button className={`backup-ind ${warn ? 'warn' : ''}`} onClick={onClick} title={title} data-testid="backup-indicator">
      {warn && <Icon name="warn" size={13} />}
      {text}
    </button>
  )
}

function SaveIndicator({ status }: { status: SaveStatus }): React.JSX.Element {
  switch (status.state) {
    case 'saved':
      return (
        <span className="save ok" data-testid="save-status" title={status.at ? `Written to disk and checked at ${new Date(status.at).toLocaleTimeString()}` : 'Saved'}>
          <Icon name="check" size={14} /> Saved{status.at ? ` · ${formatWhen(status.at)}` : ''}
        </span>
      )
    case 'dirty':
      return <span className="save pending" data-testid="save-status">Editing…</span>
    case 'saving':
      return <span className="save pending" data-testid="save-status">Saving…</span>
    case 'error':
      return (
        <span className="save err" data-testid="save-status" title={status.message}>
          <Icon name="warn" size={14} /> Not saved yet — retrying ({status.message})
        </span>
      )
  }
}
