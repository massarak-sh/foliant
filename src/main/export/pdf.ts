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

export function makePdfPrinter(load: (w: BrowserWindow, hash: string) => Promise<void>, preload: string): PdfPrinter {
  return async (html) => {
    const job = randomBytes(8).toString('hex')
    jobs.set(job, html)
    const w = new BrowserWindow({
      show: false,
      width: 1000,
      height: 1300,
      webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: false, backgroundThrottling: false }
    })
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    w.webContents.on('will-navigate', (e) => e.preventDefault())
    try {
      const ready = new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('Making the PDF took too long.')), 60_000)
        waiting.set(job, () => {
          clearTimeout(t)
          resolve()
        })
      })
      await load(w, `print?job=${job}`)
      await ready
      const pdf = await w.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true, generateDocumentOutline: true, generateTaggedPDF: true })
      return new Uint8Array(pdf)
    } finally {
      jobs.delete(job)
      waiting.delete(job)
      if (!w.isDestroyed()) w.destroy()
    }
  }
}

