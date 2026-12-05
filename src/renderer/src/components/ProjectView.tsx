import { useCallback, useEffect, useRef, useState } from 'react'
import type { Editor as TipTap } from '@tiptap/react'
import type { BinderFile, DayStats, Manifest, OpenedProject, RichDoc, SaveResult } from '../../../shared/types'
import { findItem, manuscriptOrder, manuscriptWords } from '../../../shared/binder'
import { dayKey } from '../../../shared/text'
import { api } from '../api'
import { cleanError } from '../App'
import { Binder, smartAdd } from './Binder'
import { Editor, type EditorHandle, type SaveStatus } from './Editor'
import { Toolbar } from './Toolbar'
import { SnapshotsPanel, formatWhen } from './Snapshots'
import { SettingsDialog } from './SettingsDialog'
import { QuickRef } from './QuickRef'
import { Icon } from './Icon'
import { BackupDialog } from './BackupDialog'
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

type SideTab = 'comments' | 'notes' | 'snapshots' | 'reference'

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
  const [doc, setDoc] = useState<{ id: string; content: RichDoc } | null>(null)
  const [status, setStatus] = useState<SaveStatus>({ state: 'saved', at: '' })
  const [live, setLive] = useState<{ words: number; chars: number } | null>(null)
  const [sideOpen, setSideOpen] = useState<boolean>(() => pref('foliant:sideOpen', true))
  const [sideTab, setSideTab] = useState<SideTab>(() => pref<SideTab>('foliant:sideTab', 'snapshots'))
  const showSide = (tab: SideTab | null): void => {
    if (tab) {
      setSideTab(tab)
      setPref('foliant:sideTab', tab)
    }
    setSideOpen(tab !== null)
    setPref('foliant:sideOpen', tab !== null)
  }
  const [refId, setRefId] = useState<string | null>(null)
  const [snapVersion, setSnapVersion] = useState(0)
  const [recovered, setRecovered] = useState<string[]>(project.recovered)
  const [toast, setToast] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [backupsOpen, setBackupsOpen] = useState(false)
  const [statsOpen, setStatsOpen] = useState(false)
  const [selWords, setSelWords] = useState(0)
  const [notesScope, setNotesScope] = useState<'item' | 'project'>(() => pref('foliant:notesScope', 'item'))
  const comments = useComments(path, selected)
  const [activeComment, setActiveComment] = useState<string | null>(null)
  const [focusComment, setFocusComment] = useState<string | null>(null)
  const clearFocusComment = useCallback(() => setFocusComment(null), [])
  const [zoom, setZoom] = useState<number>(() => pref('foliant:zoom2', 0))
  const [editor, setEditor] = useState<TipTap | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const handle = useRef<EditorHandle>(null)
  const loadSeq = useRef(0)

  const showToast = (t: string): void => {
    setToast(t)
    setTimeout(() => setToast((cur) => (cur === t ? null : cur)), 2600)
  }

  // Load the selected document.
  useEffect(() => {
    if (!selected) {
      setDoc(null)
      return
    }
    setPref(`foliant:last:${path}`, selected)
    const seq = ++loadSeq.current
    setLoadError(null)
    api()
      .loadDoc(path, selected)
      .then((d) => {
        if (seq !== loadSeq.current) return
        setDoc({ id: d.id, content: d.content })
        setLive({ words: d.words, chars: d.chars })
        setStatus({ state: 'saved', at: d.modified })
      })
      .catch((e) => seq === loadSeq.current && setLoadError(cleanError(e)))
  }, [path, selected])

  const select = useCallback(async (id: string) => {
    if (id === selected) return
    await handle.current?.flush()
    await comments.flush()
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
    if (!selected) return
    await handle.current?.flush()
    const now = new Date()
    const name = `Snapshot ${now.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    try {
      await api().createSnapshot(path, selected, name)
      setSnapVersion((v) => v + 1)
      showSide('snapshots')
      showToast('Snapshot taken')
    } catch (e) {
      showToast(`Snapshot failed: ${cleanError(e)}`)
    }
  }

  const restore = async (snapId: string): Promise<void> => {
    if (!selected) return
    await handle.current?.flush()
    try {
      const { doc: d, result } = await api().restoreSnapshot(path, selected, snapId)
      handle.current?.replace(d.content)
      onSaved(result, selected)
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
    if (!ed || !type || !comments.file || !selected) return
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
        void handle.current?.flush().then(() => showToast('Everything is saved'))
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
          setRefId(id)
          showSide('reference')
        }}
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
        <Toolbar editor={editor} zoom={zoom} onZoom={(z) => { setZoom(z); setPref('foliant:zoom2', z) }} onSnapshot={() => void takeSnapshot()} onComment={addComment} />
        <div className="doc-title-row">
          <span className="doc-title" data-testid="doc-title">{item?.title ?? ''}</span>
          <span className="grow" />
          {!sideOpen && (
            <button className="tool" onClick={() => showSide(sideTab)} title="Show the sidebar (comments, notes, snapshots, reference)" data-testid="open-sidebar">
              <Icon name="sidebar" />
            </button>
          )}
          <button className="tool" onClick={() => setStatsOpen(true)} title="Statistics: word counts over time, sessions, chapters" data-testid="open-stats">
            <Icon name="chart" />
          </button>
          <button className="tool wide" onClick={() => setBackupsOpen(true)} title="Backups and Google Drive" data-testid="open-backups">
            <Icon name="backup" /> Backups
          </button>
          <button className="tool" onClick={() => setSettingsOpen(true)} title="Project settings: text style, page, goal" data-testid="open-settings">
            <Icon name="settings" />
          </button>
        </div>
        {loadError && <div className="banner error">Couldn't open this item: {loadError}</div>}
        {doc && item && doc.id === selected ? (
          <Editor
            key={doc.id}
            projectPath={path}
            docId={doc.id}
            initial={doc.content}
            style={manifest.settings.text}
            page={manifest.settings.page}
            zoom={zoom}
            handleRef={handle}
            onEditor={setEditor}
            onSaved={onSaved}
            onStatus={setStatus}
            onLiveCounts={(words, chars) => setLive({ words, chars })}
            onSelectionWords={setSelWords}
            onCommentClick={(ids) => {
              setActiveComment(ids[0])
              showSide('comments')
            }}
            hiddenComments={(comments.file?.comments ?? []).filter((c) => c.resolved || c.deleted).map((c) => c.id)}
            activeComment={activeComment}
          />
        ) : (
          <div className="empty-center muted">{selected ? 'Opening…' : 'Select or create a scene in the binder.'}</div>
        )}
        <footer className="statusbar">
          <span data-testid="doc-count">
            {selWords > 0 ? `${selWords.toLocaleString()} of ` : ''}
            {live ? `${live.words.toLocaleString()} words · ${live.chars.toLocaleString()} characters` : ''}
          </span>
          <span className="sb-sep" />
          <button className="sb-btn" onClick={() => setStatsOpen(true)} title="Words in the whole manuscript (not counting the trash). Click for statistics.">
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
          <BackupIndicator path={path} onClick={() => setBackupsOpen(true)} />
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
              <button role="tab" aria-selected={sideTab === 'reference'} className={sideTab === 'reference' ? 'on' : ''} onClick={() => showSide('reference')} data-testid="tab-reference">
                Reference
              </button>
            </div>
            <button className="icon-btn subtle" onClick={() => showSide(null)} title="Hide the sidebar" aria-label="Hide the sidebar">
              <Icon name="sidebar" />
            </button>
          </div>
          {sideTab === 'comments' && selected && item && (
            <CommentsPanel
              editor={editor}
              docTitle={item.title}
              comments={comments.file?.docId === selected ? comments.file.comments : null}
              update={comments.update}
              active={activeComment}
              onActive={setActiveComment}
              focusId={focusComment}
              onFocused={clearFocusComment}
              onAdd={addComment}
              ready={!!editor && doc?.id === selected && comments.file?.docId === selected}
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
          {sideTab === 'snapshots' && selected && item && (
            <SnapshotsPanel
              projectPath={path}
              docId={selected}
              docTitle={item.title}
              version={snapVersion}
              getCurrent={() => (handle.current?.editor?.getJSON() as RichDoc) ?? null}
              onTake={() => void takeSnapshot()}
              onRestore={restore}
            />
          )}
          {sideTab === 'reference' && (
            <QuickRef projectPath={path} binder={binder} id={refId} onPick={setRefId} style={manifest.settings.text} currentId={selected} />
          )}
        </aside>
      )}
      {settingsOpen && (
        <SettingsDialog
          manifest={manifest}
          path={path}
          onClose={() => setSettingsOpen(false)}
          onSave={saveSettings}
          onBackups={() => {
            setSettingsOpen(false)
            setBackupsOpen(true)
          }}
        />
      )}
      {backupsOpen && (
        <BackupDialog projectPath={path} projectTitle={manifest.title} onClose={() => setBackupsOpen(false)} onRestored={onOpenProject} />
      )}
      {statsOpen && (
        <StatsDialog projectPath={path} binder={binder} counts={counts} goal={goal} session={session} onClose={() => setStatsOpen(false)} />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}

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
