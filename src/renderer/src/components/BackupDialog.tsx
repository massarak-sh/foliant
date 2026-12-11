import { useEffect, useState } from 'react'
import type { BackupInfo, BackupSettings } from '../../../shared/types'
import { api } from '../api'
import { cleanError } from '../App'
import { refreshBackupStatus, useBackupStatus } from '../backupStatus'
import { formatWhen } from './Snapshots'
import { Icon } from './Icon'

const GUIDE_URL = 'https://github.com/massarak-sh/foliant#setting-up-google-drive-once'

interface Props {
  /** The open project this dialog was opened from (shows its backups), if any. */
  projectPath?: string
  projectTitle?: string
  onClose: () => void
  /** A backup was restored as a new project: open it in a tab. */
  onRestored?: (p: import('../../../shared/types').OpenedProject) => void
  /** Shown inside another dialog (Project settings) instead of as its own window. */
  embedded?: boolean
}

const size = (b: number): string => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`)

export function BackupDialog({ projectPath, projectTitle, onClose, onRestored, embedded }: Props): React.JSX.Element {
  const status = useBackupStatus()
  const [s, setS] = useState<BackupSettings | null>(null)
  const [list, setList] = useState<BackupInfo[]>([])
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<BackupInfo | null>(null)
  const [showSetup, setShowSetup] = useState(false)
  const [gdrive, setGdrive] = useState<string | null>(null)

  const reloadList = async (): Promise<void> => {
    if (projectPath) setList(await api().listBackups(projectPath).catch(() => []))
  }
  useEffect(() => {
    void api().backupSettings().then(setS)
    void api().findGoogleDriveFolder().then(setGdrive).catch(() => undefined)
    void reloadList()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectPath])
  const proj = projectPath ? status?.projects[projectPath] : undefined
  useEffect(() => {
    void reloadList()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proj?.lastBackup, proj?.uploaded])

  if (!s) return embedded ? <div className="muted">Loading…</div> : <div className="modal-backdrop" />

  const commit = async (next: BackupSettings): Promise<void> => {
    setS(next)
    try {
      setS(await api().saveBackupSettings(next))
      refreshBackupStatus()
    } catch (e) {
      setMessage({ text: `Settings not saved: ${cleanError(e)}`, error: true })
    }
  }
  const setDrive = (patch: Partial<BackupSettings['drive']>): BackupSettings => ({ ...s, drive: { ...s.drive, ...patch } })
  const num = (v: string): number => Number(v.replace(',', '.'))

  const backupNow = async (): Promise<void> => {
    if (!projectPath) return
    setBusy(true)
    setMessage(null)
    const r = await api().backupNow(projectPath).catch((e) => ({ ok: false as const, error: cleanError(e) }))
    setBusy(false)
    if (!r.ok) setMessage({ text: `Backup failed: ${r.error}`, error: true })
    else setMessage({ text: 'Backup made and checked.' })
    void reloadList()
  }

  const restore = async (b: BackupInfo): Promise<void> => {
    setConfirm(null)
    setBusy(true)
    try {
      const p = await api().restoreBackup(b.path, projectPath)
      onRestored?.(p)
      onClose()
    } catch (e) {
      setMessage({ text: `Couldn't restore: ${cleanError(e)}`, error: true })
    } finally {
      setBusy(false)
    }
  }

  const drive = status?.drive ?? { state: 'off' as const }
  const connect = async (): Promise<void> => {
    setMessage(null)
    try {
      await api().driveSignIn()
      setMessage({ text: 'Connected to Google Drive. Backups will be uploaded from now on.' })
    } catch (e) {
      setMessage({ text: cleanError(e), error: true })
    }
  }

  const body = (
    <>
        <div className="explain" data-testid="save-vs-backup">
          <div>
            <b>Saving</b> keeps your project folder up to date. Foliant saves every change by itself, about a second after you stop
            typing, and checks it on disk. The Save button only does that right away; you never need to press it.
          </div>
          <div>
            <b>Backups</b> are spare copies of the whole project (text, binder, snapshots, settings), kept in a different folder.
            {s.enabled
              ? ` Foliant makes one every ${s.everyMinutes} minutes while something changes${s.onClose ? ' and when you close the project' : ''}, and keeps the last ${s.keepLast}.`
              : ' Automatic backups are switched off below.'}{' '}
            If the project folder is ever lost or damaged, or you want the book as it was yesterday, you restore a backup. Putting the
            backup folder in Google Drive also keeps a copy off this computer.
          </div>
          <div className="muted">
            <b>Snapshots</b> (in the sidebar) are different again: a saved version of one scene that you can compare with and go back to.
          </div>
        </div>

        {message && <div className={`banner ${message.error ? 'error' : 'info'}`} style={{ margin: '10px 0 0' }}>{message.text}</div>}

        {projectPath && (
          <section>
            <h4>{projectTitle ? `“${projectTitle}”` : 'This project'}</h4>
            <div className="row">
              <span className="grow">
                {proj?.running ? 'Backing up…' : proj?.lastBackup ? `Last backup: ${formatWhen(proj.lastBackup)}` : 'Not backed up yet.'}
                {proj?.lastBackup && drive.state === 'connected' && (
                  <span className="muted">{proj.uploaded ? ' · on Google Drive' : ' · waiting to upload to Drive'}</span>
                )}
              </span>
              <button className="btn small" onClick={() => void backupNow()} disabled={busy} data-testid="backup-now">
                Back up now
              </button>
            </div>
            {list.length > 0 && (
              <ul className="backup-list" data-testid="backup-list">
                {list.map((b) => (
                  <li key={b.path}>
                    <span className="grow">{formatWhen(b.created)}</span>
                    <span className="muted small">{size(b.bytes)}</span>
                    <span className={`small drive-mark ${b.onDrive ? 'on' : ''}`} title={b.onDrive ? 'Also on Google Drive' : 'Only on this computer'}>
                      {b.onDrive ? 'Drive ✓' : ''}
                    </span>
                    <button className="btn small subtle" onClick={() => void api().showBackupFile(b.path)}>
                      Show
                    </button>
                    <button className="btn small" onClick={() => setConfirm(b)} disabled={busy} data-testid="backup-restore">
                      Restore…
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <section>
          <h4>Automatic backups</h4>
          <label className="check">
            <input type="checkbox" checked={s.enabled} onChange={(e) => void commit({ ...s, enabled: e.target.checked })} />
            Back up open projects automatically
          </label>
          {s.enabled && (
            <>
              <label className="inline">
                Every{' '}
                <input
                  type="number"
                  min="5"
                  step="5"
                  value={s.everyMinutes}
                  onChange={(e) => setS({ ...s, everyMinutes: num(e.target.value) })}
                  onBlur={() => void commit(s)}
                />{' '}
                minutes while a project is open <span className="muted">(only if something changed)</span>
              </label>
              <label className="check">
                <input type="checkbox" checked={s.onClose} onChange={(e) => void commit({ ...s, onClose: e.target.checked })} />
                Also back up when I close a project or quit Foliant
              </label>
            </>
          )}
          <label>
            Backup folder
            <div className="row">
              <input className="grow" readOnly value={status?.folder ?? s.folder} title={status?.folder} />
              <button
                className="btn"
                onClick={async () => {
                  const f = await api().chooseBackupFolder(status?.folder)
                  if (f) void commit({ ...s, folder: f })
                }}
              >
                Change…
              </button>
              <button className="btn" onClick={() => void api().openBackupFolder()} title="Open the backup folder in Explorer">
                Open
              </button>
            </div>
          </label>
          {gdrive && !(status?.folder ?? '').toLowerCase().startsWith(gdrive.slice(0, gdrive.lastIndexOf('Foliant Backups')).toLowerCase()) && (
            <div className="setup-box row">
              <span className="grow hint">
                Google Drive for desktop is installed. Keep backups in your Drive folder and Google copies every new one to the cloud by itself, with no sign-ins in Foliant.
              </span>
              <button className="btn small primary" onClick={() => void commit({ ...s, folder: gdrive })} data-testid="use-gdrive-folder" title={gdrive}>
                Use my Google Drive folder
              </button>
            </div>
          )}
          {gdrive && (status?.folder ?? '').toLowerCase().startsWith(gdrive.slice(0, gdrive.lastIndexOf('Foliant Backups')).toLowerCase()) && (
            <p className="hint ok-text">
              <Icon name="check" size={13} /> Backups are in your Google Drive folder, so Google uploads them automatically.
            </p>
          )}
          {!gdrive && (
            <p className="hint">
              Tip: to get backups into Google Drive automatically, install{' '}
              <a href="#" onClick={(e) => { e.preventDefault(); void api().openExternal('https://www.google.com/drive/download/') }}>
                Google Drive for desktop
              </a>{' '}
              and choose a folder inside your Drive here. A folder on another disk or a USB stick also protects you if this disk fails.
            </p>
          )}
          <label className="inline">
            Keep the last{' '}
            <input type="number" min="1" value={s.keepLast} onChange={(e) => setS({ ...s, keepLast: num(e.target.value) })} onBlur={() => void commit(s)} data-testid="keep-last" />{' '}
            backups of each project <span className="muted">(older ones are deleted)</span>
          </label>
        </section>

        <section>
          <h4>Upload straight to Google Drive (advanced)</h4>
          <label className="check">
            <input type="checkbox" checked={s.drive.enabled} onChange={(e) => void commit(setDrive({ enabled: e.target.checked }))} data-testid="drive-enabled" />
            Upload every new backup through Google's API
          </label>
          {!s.drive.enabled && (
            <p className="hint">Only needed without Google Drive for desktop. It needs a one-time setup in your Google account, and Google may ask you to sign in again every 7 days.</p>
          )}
          {s.drive.enabled && (
            <>
              <div className="drive-status" data-testid="drive-status">
                {drive.state === 'connected' && (
                  <>
                    <span className="ok-text">
                      <Icon name="check" size={14} /> Connected{drive.email ? ` as ${drive.email}` : ''}
                    </span>
                    <span className="grow" />
                    <button className="btn small subtle" onClick={() => void api().driveSignOut()}>
                      Disconnect
                    </button>
                  </>
                )}
                {drive.state === 'signed-out' && (
                  <>
                    <span className="grow">Not connected yet.</span>
                    <button className="btn small primary" onClick={() => void connect()} data-testid="drive-connect">
                      Connect Google Drive…
                    </button>
                  </>
                )}
                {drive.state === 'signing-in' && (
                  <>
                    <span className="grow">Finish signing in in your browser…</span>
                    <button className="btn small" onClick={() => void api().driveCancelSignIn()}>
                      Cancel
                    </button>
                  </>
                )}
                {drive.state === 'needs-sign-in' && (
                  <>
                    <span className="grow err-text">
                      <Icon name="warn" size={14} /> {drive.message}
                    </span>
                    <button className="btn small primary" onClick={() => void connect()}>
                      Sign in again…
                    </button>
                  </>
                )}
                {drive.state === 'not-set-up' && <span className="grow">One-time setup needed: add your Google client ID below.</span>}
              </div>
              {drive.state === 'connected' && (
                <div className="row small muted">
                  <span className="grow">
                    {status?.pendingUploads ? `${status.pendingUploads} backup${status.pendingUploads === 1 ? '' : 's'} waiting to upload. ` : 'Everything is uploaded. '}
                    {status?.lastUpload ? `Last upload: ${formatWhen(status.lastUpload)}.` : ''}
                    {status?.lastUploadError && <span className="err-text"> Last try failed: {status.lastUploadError} (will retry)</span>}
                  </span>
                  {!!status?.pendingUploads && (
                    <button className="btn small" onClick={() => void api().driveUploadNow()}>
                      Upload now
                    </button>
                  )}
                </div>
              )}
              <p className="hint">
                Backups go to a folder called <b>Foliant Backups</b> in your Drive. Foliant can only see the files it puts there, nothing else in your Drive.
              </p>
              <label className="inline">
                On Drive keep the last{' '}
                <input type="number" min="1" value={s.drive.keepLast} onChange={(e) => setS(setDrive({ keepLast: num(e.target.value) }))} onBlur={() => void commit(s)} />{' '}
                backups
              </label>
              {drive.state === 'not-set-up' || showSetup ? (
                <div className="setup-box">
                  <p className="hint">
                    Google needs to know which app is asking. You create a free “client ID” in your own Google account once (about 10 minutes, no payment).{' '}
                    <a href="#" onClick={(e) => { e.preventDefault(); void api().openExternal(GUIDE_URL) }}>
                      Step-by-step guide
                    </a>
                  </p>
                  <label>
                    Client ID
                    <input value={s.drive.clientId} onChange={(e) => setS(setDrive({ clientId: e.target.value }))} onBlur={() => void commit(s)} placeholder="…apps.googleusercontent.com" spellCheck={false} data-testid="drive-client-id" />
                  </label>
                  <label>
                    Client secret
                    <input value={s.drive.clientSecret} onChange={(e) => setS(setDrive({ clientSecret: e.target.value }))} onBlur={() => void commit(s)} placeholder="GOCSPX-…" spellCheck={false} />
                  </label>
                </div>
              ) : (
                <button className="btn small subtle" onClick={() => setShowSetup(true)}>
                  Google client ID…
                </button>
              )}
            </>
          )}
        </section>

    </>
  )

  const confirmBox = confirm && (
        <div className="modal-backdrop" onMouseDown={(e) => { e.stopPropagation(); setConfirm(null) }}>
          <div className="modal small" onMouseDown={(e) => e.stopPropagation()}>
            <h3>Restore this backup?</h3>
            <p>
              Foliant will make a <b>separate copy</b> of the project as it was on {formatWhen(confirm.created)} and open it in a new tab.
              Your current project stays exactly as it is, so you can compare them and copy back what you need.
            </p>
            <div className="row end">
              <button className="btn" onClick={() => setConfirm(null)}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => void restore(confirm)} data-testid="confirm-backup-restore">
                Restore as a copy
              </button>
            </div>
          </div>
        </div>
      )

  if (embedded) {
    return (
      <div className="backups-embedded" data-testid="backup-dialog">
        {body}
        {confirmBox}
      </div>
    )
  }
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal settings backups" onMouseDown={(e) => e.stopPropagation()} data-testid="backup-dialog">
        <h3>Backups</h3>
        {body}
        <div className="row end">
          <button className="btn primary" onClick={() => void commit(s).then(onClose)} data-testid="backup-done">
            Done
          </button>
        </div>
      </div>
      {confirmBox}
    </div>
  )
}
