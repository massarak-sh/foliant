import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Editor as TipTap } from '@tiptap/react'
import type { BinderFile, DayStats, Manifest, OpenedProject, RichDoc, SaveResult } from '../../../shared/types'
import { openComments } from '../../../shared/types'
import { findItem, locate, manuscriptOrder, manuscriptWords, walk } from '../../../shared/binder'
import { dayKey } from '../../../shared/text'
import { api } from '../api'
import { cleanError } from '../App'
import { Binder, smartAdd } from './Binder'
import { Editor, type EditorHandle, type SaveStatus } from './Editor'
import { Toolbar, ZOOM_MAX, ZOOM_MIN } from './Toolbar'
import { SnapshotsPanel, formatWhen } from './Snapshots'
import { SettingsDialog, type SettingsTab } from './SettingsDialog'
import { baseId } from '../../../shared/translation'
import { ExportDialog } from './ExportDialog'
import { Icon } from './Icon'
import { flushAll } from '../flush'
import { useBackupStatus } from '../backupStatus'
import { useComments } from '../comments'
import { CommentsPanel } from './CommentsPanel'
import { NotesPanel } from './NotesPanel'
import { StatsDialog } from './StatsDialog'
import { newCommentId } from '../editor/comments'
import { selectMatch, type HighlightQuery } from '../editor/search'
import { SearchPanel, type SearchState } from './SearchPanel'
import type { SearchHit } from '../../../shared/search'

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
  /** Export dialog: false = closed, null = whole manuscript, id = start with that binder item. */
  const [exportOpen, setExportOpen] = useState<false | null | string>(false)
  const [exportMode, setExportMode] = useState<'export' | 'print'>('export')
  const [statsOpen, setStatsOpen] = useState(false)
  const [selWords, setSelWords] = useState(0)
  const [notesScope, setNotesScope] = useState<'item' | 'project'>(() => pref('foliant:notesScope', 'item'))
  const comments = useComments(path, focusDoc)
  const [activeComment, setActiveComment] = useState<string | null>(null)
  const [focusComment, setFocusComment] = useState<string | null>(null)
  const clearFocusComment = useCallback(() => setFocusComment(null), [])
  // ---- open comments in the whole project, shown in the binder ----
  const [commentCounts, setCommentCounts] = useState<Record<string, number>>({})
  useEffect(() => {
    void api().commentCounts(path).then((c) => setCommentCounts((cur) => ({ ...c, ...cur }))).catch(() => undefined)
  }, [path])
  // The open scene's comments may not be saved yet: count them as they are on screen.
  useEffect(() => {
    const f = comments.file
    if (f) setCommentCounts((c) => (c[f.docId] === openComments(f) ? c : { ...c, [f.docId]: openComments(f) }))
  }, [comments.file])
  const [dialogue, setDialogue] = useState<boolean>(() => pref('foliant:dialogue', false))
  const [backingUp, setBackingUp] = useState(false)
  // ---- project search ----
  const [search, setSearch] = useState<SearchState>({ query: '', matchCase: false, wholeWord: false })
  const searchOpen = search.query.trim() !== ''
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  const [searchBusy, setSearchBusy] = useState(false)
  const [searchRev, setSearchRev] = useState(0)
  const [current, setCurrent] = useState<{ id: string; n: number } | null>(null)
  const [searchFocus, setSearchFocus] = useState(0)
  const searchOpenRef = useRef(false)
  searchOpenRef.current = searchOpen
  const highlight = useMemo<HighlightQuery | null>(
    () => (searchOpen && search.query.trim() ? { query: search.query, matchCase: search.matchCase, wholeWord: search.wholeWord } : null),
    [searchOpen, search]
  )
  const [binderWidth, setBinderWidth] = useState<number>(() => clampBinder(pref('foliant:binderWidth', BINDER_DEFAULT)))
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
    if (!cur || !ids.includes(baseId(cur))) setFocusDoc(ids[0] ?? null)
    Promise.all(ids.map((id) => api().loadDoc(path, id)))
      .then((all) => {
        if (seq !== loadSeq.current) return
        setDocs(all.map((d) => ({ id: d.id, content: d.content })))
        setLiveMap(Object.fromEntries(all.map((d) => [d.id, { words: d.words, chars: d.chars }])))
        const newest = all.map((d) => d.modified).filter(Boolean).sort().pop()
        setStatus({ state: 'saved', at: newest ?? '' })
      })
      .catch((e) => seq === loadSeq.current && setLoadError(cleanError(e)))
    // Which comments are resolved, so they stay unhighlighted in every scene of the view.
    if (ids.length > 1) {
      void Promise.all(ids.map((id) => api().loadComments(path, id).catch(() => null))).then((files) => {
        if (seq !== loadSeq.current) return
        const out: Record<string, string[]> = {}
        for (const f of files) if (f) out[f.docId] = f.comments.filter((c) => c.resolved || c.deleted).map((c) => c.id)
        setHiddenByDoc(out)
      })
    }
  }, [path, selected, viewKey])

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
    if (searchOpenRef.current) setSearchRev((v) => v + 1)
    setToday(r.today)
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

  /** Saves everything, then makes a backup right now (the same one as in Settings › Backups). */
  const backUp = async (): Promise<void> => {
    setBackingUp(true)
    try {
      await comments.flush()
      await flushAll()
      const r = await api().backupNow(path)
      if (!r.ok) showToast(`Backup failed: ${r.error}`)
      else if (r.skipped) showToast('Already backed up: nothing has changed since the last backup')
      else showToast('Backup made and checked')
    } catch (e) {
      showToast(`Backup failed: ${cleanError(e)}`)
    } finally {
      setBackingUp(false)
    }
  }

  /** Opens the next scene (in binder order, going round) that has open comments. */
  const nextComments = (): void => {
    const ids = [...walk([...binder.manuscript, ...binder.scraps])].map((i) => i.id)
    const withComments = ids.filter((id) => commentCounts[id])
    if (!withComments.length) return
    const at = ids.indexOf(focusDoc ? baseId(focusDoc) : '')
    const next = withComments.find((id) => ids.indexOf(id) > at) ?? withComments[0]
    showSide('comments')
    void select(next)
  }

  // ---- Where she was: the open item, the scroll position and the cursor, restored on the next start ----
  const centerRef = useRef<HTMLElement | null>(null)
  const spotKey = `foliant:spot:${path}`
  /** Until the saved spot has been put back, scrolling must not overwrite it. */
  const spotPending = useRef(true)
  const spotTimer = useRef<number | undefined>(undefined)
  const saveSpot = useCallback(() => {
    if (spotPending.current) return
    window.clearTimeout(spotTimer.current)
    spotTimer.current = window.setTimeout(() => {
      const scroller = centerRef.current?.querySelector<HTMLElement>('.editor-scroll')
      const doc = focusRef.current
      const ed = doc ? handles.current.get(doc)?.editor : null
      const spot: Spot = { sel: selected, top: scroller?.scrollTop ?? 0, doc, pos: ed && !ed.isDestroyed ? ed.state.selection.from : null }
      setPref(spotKey, spot)
    }, 300)
  }, [selected, spotKey])
  useEffect(() => {
    const el = centerRef.current
    if (!el) return
    el.addEventListener('scroll', saveSpot, true)
    el.addEventListener('keyup', saveSpot, true)
    el.addEventListener('mouseup', saveSpot, true)
    return () => {
      el.removeEventListener('scroll', saveSpot, true)
      el.removeEventListener('keyup', saveSpot, true)
      el.removeEventListener('mouseup', saveSpot, true)
    }
  }, [saveSpot])
  useEffect(() => {
    if (!spotPending.current || !visible || !docs) return
    const spot = pref<Spot | null>(spotKey, null)
    if (!spot || spot.sel !== selected) {
      spotPending.current = false
      return
    }
    let cancelled = false
    let userMoved = false
    const el = centerRef.current
    const stop = (): void => {
      userMoved = true
    }
    el?.addEventListener('wheel', stop, { once: true })
    el?.addEventListener('keydown', stop, { once: true })
    el?.addEventListener('mousedown', stop, { once: true })
    const timers: number[] = []
    const apply = (withCursor: boolean): void => {
      if (cancelled || userMoved) return
      if (withCursor && spot.doc && spot.pos !== null) {
        const ed = handles.current.get(spot.doc)?.editor
        if (ed && !ed.isDestroyed) {
          const pos = Math.max(1, Math.min(spot.pos, ed.state.doc.content.size - 1))
          ed.commands.focus(pos, { scrollIntoView: false })
        }
      }
      const scroller = el?.querySelector<HTMLElement>('.editor-scroll')
      if (scroller) scroller.scrollTop = spot.top
    }
    // The pages are laid out over a few frames; put the scroll position back as they settle.
    timers.push(window.setTimeout(() => apply(true), 60))
    for (const ms of [250, 600, 1200]) timers.push(window.setTimeout(() => apply(false), ms))
    timers.push(window.setTimeout(() => (spotPending.current = false), 1300))
    return () => {
      cancelled = true
      timers.forEach((t) => window.clearTimeout(t))
      el?.removeEventListener('wheel', stop)
      el?.removeEventListener('keydown', stop)
      el?.removeEventListener('mousedown', stop)
      spotPending.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docs, visible])

  // Search runs a moment after typing stops, and again after saves while the panel is open.
  useEffect(() => {
    if (!searchOpen || !search.query.trim()) {
      setHits(null)
      setSearchBusy(false)
      return
    }
    let stale = false
    setSearchBusy(true)
    const t = window.setTimeout(async () => {
      try {
        await flushAll()
        const r = await api().search(path, search.query, { matchCase: search.matchCase, wholeWord: search.wholeWord })
        if (!stale) setHits(r)
      } catch {
        if (!stale) setHits([])
      } finally {
        if (!stale) setSearchBusy(false)
      }
    }, searchRev ? 700 : 200)
    return () => {
      stale = true
      window.clearTimeout(t)
    }
  }, [searchOpen, search, searchRev, path])
  useEffect(() => setCurrent(null), [search])

  /** A match to show once its scene has opened. */
  const pendingJump = useRef<{ id: string; n: number; focus: boolean } | null>(null)
  const jumpTo = useCallback(
    (id: string, n: number, focus: boolean, tries = 12): void => {
      const ed = handles.current.get(id)?.editor
      if (ed && highlight && selectMatch(ed, { ...highlight, current: n }, n, focus)) {
        if (focus) setFocusDoc(id)
        return
      }
      if (tries > 0) window.setTimeout(() => jumpTo(id, n, focus, tries - 1), 80)
    },
    [highlight]
  )
  const pickMatch = (id: string, n: number, focus = true): void => {
    setCurrent({ id, n })
    if (viewIds.includes(id) && docs?.some((d) => d.id === id)) jumpTo(id, n, focus)
    else {
      pendingJump.current = { id, n, focus }
      void select(id)
    }
  }
  useEffect(() => {
    const j = pendingJump.current
    if (!j || !docs?.some((d) => d.id === j.id)) return
    pendingJump.current = null
    jumpTo(j.id, j.n, j.focus)
  }, [docs, jumpTo])

  const openSearch = (): void => setSearchFocus((v) => v + 1)

  const changeZoom = (z: number): void => {
    setZoom(z)
    setPref('foliant:zoom2', z)
  }
  /** To the next 10%; from "Fit width" it starts at the size the page has now. */
  const stepZoom = (dir: 1 | -1): void => {
    const shown = centerRef.current?.querySelector<HTMLElement>('.pages-zoom')
    const pct = Math.round((zoom || Number(shown?.style.zoom) || 1) * 100)
    const next = dir > 0 ? Math.floor(pct / 10) * 10 + 10 : Math.ceil(pct / 10) * 10 - 10
    changeZoom(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next / 100)))
  }

  // Keyboard shortcuts (only for the visible project).
  useEffect(() => {
    if (!visible) return
    const onKey = (e: KeyboardEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return
      if (!e.altKey && e.code === 'KeyF') {
        e.preventDefault()
        openSearch()
      } else if (e.altKey && e.code === 'KeyM') {
        e.preventDefault()
        addComment()
      } else if (e.altKey) {
        return
      } else if (e.key === '+' || e.key === '=' || e.key === '-') {
        e.preventDefault()
        stepZoom(e.key === '-' ? -1 : 1)
      } else if (e.key === '0') {
        e.preventDefault()
        changeZoom(0)
      } else if (e.key === '5') {
        e.preventDefault()
        void takeSnapshot()
      } else if (e.key.toLowerCase() === 'p' && !e.shiftKey) {
        e.preventDefault()
        setExportMode('print')
        setExportOpen(null)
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
  const focusTitle = focusItem?.title ?? ''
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
      highlight={highlight && current?.id === d.id ? { ...highlight, current: current.n } : highlight}
      dialogue={dialogue}
      label={findItem(binder, d.id)?.title}
      onAutoSnapshot={() => {
        setSnapVersion((v) => v + 1)
        showToast('The scene as it was before the paste is kept in Snapshots')
      }}
      {...extra}
    />
  )
  const total = manuscriptWords(binder, counts)
  const goal = manifest.settings.dailyGoal
  const net = today.added - today.removed

  return (
    <div className="project">
      <SearchPanel
        width={binderWidth}
        state={search}
        onState={setSearch}
        hits={hits}
        busy={searchBusy}
        current={current}
        onPick={(id, n) => pickMatch(id, n, false)}
        onClose={() => {
          setSearch((s) => ({ ...s, query: '' }))
          setCurrent(null)
        }}
        focusTick={searchFocus}
      >
        <Binder
          comments={commentCounts}
          onComments={nextComments}
          binder={binder}
          counts={counts}
          selected={selected}
          onSelect={(id) => void select(id)}
          onChange={changeBinder}
          onEmptyTrash={() => void emptyTrash()}
          onQuickRef={(id) => {
            void handle.current?.flush().then(() => api().openQuickRef(path, id))
          }}
          onExport={(id) => {
            setExportMode('export')
            setExportOpen(id)
          }}
        />
      </SearchPanel>
      <Splitter
        width={binderWidth}
        onChange={setBinderWidth}
        onDone={(w) => setPref('foliant:binderWidth', w)}
      />
      <main className="center-pane" ref={centerRef}>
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
        <Toolbar editor={editor} zoom={zoom} onZoom={changeZoom} onZoomStep={stepZoom} onComment={addComment} />
        <div className="doc-title-row">
          <span className="doc-title" data-testid="doc-title">
            {item?.title ?? ''}
            {multi && <span className="muted"> · {viewIds.length} {viewIds.length === 1 ? 'item' : 'items'}, one after another</span>}
          </span>
          {selected && locate(binder, selected)?.area === 'scraps' && (
            <span className="scrap-tag" title="This is in Scraps: it isn't counted in the manuscript and is never exported." data-testid="scrap-tag">
              Scraps · not counted
            </span>
          )}
          <span className="grow" />
          {!sideOpen && (
            <button className="tool" onClick={() => showSide(sideTab)} title="Show the sidebar (comments, notes, snapshots)" data-testid="open-sidebar">
              <Icon name="sidebar" />
            </button>
          )}
          <button
            className={`tool wide ${dialogue ? 'on' : ''}`}
            title="Highlight dialogue while you work (only on screen: never saved, exported or printed)"
            aria-label="Highlight dialogue"
            aria-pressed={dialogue}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setDialogue(!dialogue)
              setPref('foliant:dialogue', !dialogue)
            }}
            data-testid="toggle-dialogue"
          >
            <Icon name="quote" /> <span className="row-label">Dialogue</span>
          </button>
          <button className="tool" onClick={() => setStatsOpen(true)} title="Statistics: word counts over time and by chapter" data-testid="open-stats">
            <Icon name="chart" />
          </button>
          <button
            className="tool"
            onClick={() => {
              setExportMode('print')
              setExportOpen(null)
            }}
            title="Print (Ctrl+P): the whole manuscript or chosen chapters, one page per sheet or two A5 pages on A4"
            data-testid="open-print"
          >
            <Icon name="print" />
          </button>
          <button
            className="tool"
            onClick={() => {
              setExportMode('export')
              setExportOpen(null)
            }}
            title="Export to Word, PDF, EPUB or FB2"
            data-testid="open-export"
          >
            <Icon name="export" />
          </button>
          <button className="tool wide" onClick={() => void saveAll()} aria-label="Save" title="Foliant saves by itself as you type. This button just saves right now (Ctrl+S). Backups are separate, spare copies: use Back up, next to this button." data-testid="save-project">
            <Icon name="save" /> <span className="row-label">Save</span>
          </button>
          <button className="tool wide" onClick={() => void backUp()} disabled={backingUp} aria-label="Back up now" title="Make a backup copy of the whole project right now. Automatic backups and where they go: Settings › Backups." data-testid="back-up">
            <Icon name="backup" /> <span className="row-label">{backingUp ? 'Backing up…' : 'Back up'}</span>
          </button>
          <button className="tool" onClick={() => setSettingsOpen('writing')} title="Project settings: text style, page, goal, backups" data-testid="open-settings">
            <Icon name="settings" />
          </button>
        </div>
        {loadError && <div className="banner error">Couldn't open this item: {loadError}</div>}
        {docs && item && docs.length > 0 && docs.map((d) => d.id).join(',') === viewKey ? (
          multi ? (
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
            {live ? `${live.words.toLocaleString()} words` : ''}
            {live && <span className="sb-long"> · {live.chars.toLocaleString()} chars</span>}
          </span>
          <span className="sb-sep" />
          <button className="sb-btn sb-shrink" onClick={() => setStatsOpen(true)} title="Words in the whole manuscript (not counting the scraps or the trash). Click for statistics.">
            <span className="sb-long">Manuscript: {total.toLocaleString()} words</span>
            <span className="sb-short">Total {total.toLocaleString()}</span>
          </button>
          <span className="sb-sep" />
          <button className="sb-btn today" onClick={() => setStatsOpen(true)} title="Words written and cut today in the manuscript (scraps are not counted). Click for statistics." data-testid="today-count">
            Today: <span className="plus">+{today.added.toLocaleString()}</span> <span className="minus">−{today.removed.toLocaleString()}</span>{' '}
            <b className="sb-long">({net >= 0 ? '+' : '−'}{Math.abs(net).toLocaleString()} net)</b>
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
          mode={exportMode}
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
        <StatsDialog projectPath={path} binder={binder} counts={counts} goal={goal} onClose={() => setStatsOpen(false)} />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

interface Spot {
  sel: string | null
  top: number
  doc: string | null
  pos: number | null
}

const BINDER_DEFAULT = 260
const clampBinder = (w: number): number => Math.round(Math.min(Math.max(Number(w) || BINDER_DEFAULT, 170), Math.max(260, window.innerWidth * 0.5)))

/** The draggable edge between the binder and the page. Double-click puts it back. */
function Splitter({ width, onChange, onDone }: { width: number; onChange: (w: number) => void; onDone: (w: number) => void }): React.JSX.Element {
  const start = (e: React.PointerEvent<HTMLDivElement>): void => {
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const x0 = e.clientX
    let w = width
    document.body.classList.add('resizing')
    const move = (ev: PointerEvent): void => {
      w = clampBinder(width + ev.clientX - x0)
      onChange(w)
    }
    const up = (): void => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      document.body.classList.remove('resizing')
      onDone(w)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  const key = (e: React.KeyboardEvent): void => {
    const step = e.shiftKey ? 40 : 10
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const w = clampBinder(width + (e.key === 'ArrowRight' ? step : -step))
    onChange(w)
    onDone(w)
  }
  return (
    <div
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to make the binder wider or narrower (double-click: back to normal)"
      onPointerDown={start}
      onKeyDown={key}
      onDoubleClick={() => {
        onChange(BINDER_DEFAULT)
        onDone(BINDER_DEFAULT)
      }}
      data-testid="binder-splitter"
    />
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
          <Icon name="check" size={14} /> Saved{status.at ? <span className="sb-long"> · {formatWhen(status.at)}</span> : ''}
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
