import { app, type Session } from 'electron'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { readJson, writeJsonVerified } from './storage/atomic'
import type { AppPrefs, WritingToolsState } from '../shared/types'
import { DEFAULT_APP_PREFS, normalizeAppPrefs } from '../shared/types'
import { findWritingTools, parseTasklist } from '../shared/writingTools'

/**
 * Grammarly and ProWritingAid on Windows read and change text in other apps through Windows'
 * accessibility interface (UI Automation). Chromium, and so Electron, only builds that
 * interface when it notices an app asking for it, and that detection isn't always reliable.
 * So Foliant can switch it on itself: always, never, or automatically while one of the two
 * tools is running (the default, because the accessibility tree costs a little speed).
 */

const prefsFile = (): string => path.join(app.getPath('userData'), 'app-settings.json')

function runningProcesses(): Promise<string[]> {
  return new Promise((resolve) => {
    if (process.env.FOLIANT_FAKE_PROCESSES !== undefined) {
      resolve(process.env.FOLIANT_FAKE_PROCESSES.split(',').filter(Boolean))
      return
    }
    if (process.platform !== 'win32') {
      execFile('ps', ['-A', '-o', 'comm='], { timeout: 5000 }, (err, out) => resolve(err ? [] : out.split('\n').map((l) => path.basename(l.trim()))))
      return
    }
    execFile('tasklist', ['/FO', 'CSV', '/NH'], { timeout: 5000, windowsHide: true }, (err, out) => resolve(err ? [] : parseTasklist(out)))
  })
}

export class WritingTools {
  private prefs: AppPrefs = { ...DEFAULT_APP_PREFS }
  private detected: string[] = []
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly sessions: () => Session[], private readonly onState: (s: WritingToolsState) => void) {}

  async start(): Promise<void> {
    try {
      this.prefs = normalizeAppPrefs(await readJson<Partial<AppPrefs>>(prefsFile()))
    } catch {
      /* first run: defaults */
    }
    await this.detect()
    // Grammarly or ProWritingAid may be started after Foliant: look again now and then.
    this.timer = setInterval(() => void this.detect(), 60_000)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }

  getPrefs(): AppPrefs {
    return { ...this.prefs }
  }

  async savePrefs(p: Partial<AppPrefs>): Promise<WritingToolsState> {
    this.prefs = normalizeAppPrefs({ ...this.prefs, ...p })
    await writeJsonVerified(prefsFile(), this.prefs)
    this.apply()
    return this.state()
  }

  state(): WritingToolsState {
    return { prefs: this.getPrefs(), detected: [...this.detected], accessibility: app.isAccessibilitySupportEnabled() }
  }

  /** Call when a new window (and so maybe a new session) appears. */
  apply(): void {
    const want = this.prefs.grammarTools === 'on' || (this.prefs.grammarTools === 'auto' && this.detected.length > 0)
    // Once switched on, leave it on until Foliant restarts: turning the accessibility tree off
    // under a running Grammarly would make it lose its place in the text. 'off' only means Foliant
    // doesn't switch it on itself (a screen reader may still need it).
    if (want && !app.isAccessibilitySupportEnabled()) app.setAccessibilitySupportEnabled(true)
    for (const s of this.sessions()) s.setSpellCheckerEnabled(this.prefs.spellcheck)
    this.onState(this.state())
  }

  private async detect(): Promise<void> {
    const before = this.detected.join()
    this.detected = findWritingTools(await runningProcesses())
    if (before !== this.detected.join() || this.timer === null) this.apply()
  }
}
