import { useSyncExternalStore } from 'react'
import { api } from './api'

export type Theme = 'light' | 'charcoal'
const KEY = 'foliant:theme'

/** The color scheme, the same for every project and window. Kept in localStorage so it is known before the first paint. */
export const getTheme = (): Theme => {
  try {
    return localStorage.getItem(KEY) === 'charcoal' ? 'charcoal' : 'light'
  } catch {
    return 'light'
  }
}

const listeners = new Set<() => void>()

function apply(): void {
  document.documentElement.dataset.theme = getTheme()
  for (const l of listeners) l()
}

/** Call once per window, before drawing (not in the hidden print window: paper is always white). */
export function startTheme(mainWindow: boolean): void {
  apply()
  if (mainWindow) void api().setDarkFrame(getTheme() === 'charcoal')
  // Another Foliant window changed it.
  window.addEventListener('storage', (e) => e.key === KEY && apply())
}

export function setTheme(t: Theme): void {
  try {
    localStorage.setItem(KEY, t)
  } catch {
    /* ignore */
  }
  apply()
  void api().setDarkFrame(t === 'charcoal')
}

export const useTheme = (): Theme =>
  useSyncExternalStore((l) => {
    listeners.add(l)
    return () => listeners.delete(l)
  }, getTheme)
