import { BrowserWindow, ipcMain } from 'electron'
import { randomBytes } from 'node:crypto'
import type { PdfPrinter } from './render'

// ---------- PDF: a hidden window prints the HTML with Chromium ----------

const jobs = new Map<string, { css: string; body: string }>()
const waiting = new Map<string, () => void>()

export function registerPrintIpc(): void {
  ipcMain.handle('print:job', (_e, job: string) => {
    const j = jobs.get(job)
    if (!j) throw new Error('Unknown print job')
    return j
  })
  ipcMain.on('print:ready', (_e, job: string) => waiting.get(job)?.())
}

type Html = { css: string; body: string }

/** Lays the HTML out in a hidden window (same fonts as the page view), then hands the window to `use`. */
async function withPrintWindow<T>(
  load: (w: BrowserWindow, hash: string) => Promise<void>,
  preload: string,
  html: Html,
  use: (w: BrowserWindow) => Promise<T>
): Promise<T> {
  const job = randomBytes(8).toString('hex')
  jobs.set(job, html)
  const w = new BrowserWindow({
    show: false,
    width: 1000,
    height: 1300,
    title: 'Foliant – printing',
    webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: false, backgroundThrottling: false }
  })
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.on('will-navigate', (e) => e.preventDefault())
  try {
    const ready = new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Laying out the pages took too long.')), 60_000)
      waiting.set(job, () => {
        clearTimeout(t)
        resolve()
      })
    })
    await load(w, `print?job=${job}`)
    await ready
    return await use(w)
  } finally {
    jobs.delete(job)
    waiting.delete(job)
    if (!w.isDestroyed()) w.destroy()
  }
}

export function makePdfPrinter(load: (w: BrowserWindow, hash: string) => Promise<void>, preload: string): PdfPrinter {
  return (html) =>
    withPrintWindow(load, preload, html, async (w) => {
      const pdf = await w.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true, generateDocumentOutline: true, generateTaggedPDF: true })
      return new Uint8Array(pdf)
    })
}

/** What the system print dialog should start with. */
export interface PaperHint {
  widthMm: number
  heightMm: number
  landscape: boolean
}

export type Printer = (html: Html, paper: PaperHint) => Promise<{ ok: true } | { ok: false; canceled?: boolean; error?: string }>

/** Prints with the system print dialog (the person picks the printer, copies, two-sided…). */
export function makePrinter(load: (w: BrowserWindow, hash: string) => Promise<void>, preload: string): Printer {
  return (html, paper) =>
    withPrintWindow(load, preload, html, (w) => {
      const a4 = Math.abs(paper.widthMm - 210) < 1 && Math.abs(paper.heightMm - 297) < 1
      return new Promise((resolve) => {
        w.webContents.print(
          {
            silent: false,
            printBackground: true,
            landscape: paper.landscape,
            // Electron wants portrait sizes in microns; "landscape" turns the sheet.
            pageSize: a4 ? 'A4' : { width: Math.round(paper.widthMm * 1000), height: Math.round(paper.heightMm * 1000) },
            margins: { marginType: 'none' }
          },
          (ok, reason) => {
            if (ok) resolve({ ok: true })
            else if (/cancel/i.test(reason)) resolve({ ok: false, canceled: true })
            else resolve({ ok: false, error: reason || 'The printer did not accept the job.' })
          }
        )
      })
    })
}
