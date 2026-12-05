import { api } from './api'

/**
 * The hidden window that makes PDFs (#print?job=…). It loads the same page as the app, so it has the
 * same bundled fonts (EB Garamond) as the page view, and Chromium lays out the text the same way.
 */
export async function runPrintPage(job: string): Promise<void> {
  const { css, body } = await api().printJob(job)
  const style = document.createElement('style')
  style.textContent = `html, body, #root { height: auto !important; overflow: visible !important; background: #fff !important; }\n${css}`
  document.head.appendChild(style)
  document.getElementById('root')!.innerHTML = body
  // Wait until every font used on the page has loaded, then for layout to settle.
  const fams = new Set<string>()
  for (const el of document.querySelectorAll<HTMLElement>('.book, .book *')) fams.add(getComputedStyle(el).font)
  await Promise.all([...fams].map((f) => document.fonts.load(f).catch(() => undefined)))
  await document.fonts.ready
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  api().printReady(job)
}
