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

/** Colors for the dialogue highlight; the shades for each scheme are in app.css. */
export const DIALOGUE_COLORS = ['lilac', 'blue', 'teal', 'green', 'rose', 'grey'] as const
export type DialogueColor = (typeof DIALOGUE_COLORS)[number]
const DIALOGUE_KEY = 'foliant:dialogueColor'

export const getDialogueColor = (): DialogueColor => {
  try {
    return DIALOGUE_COLORS.find((c) => c === localStorage.getItem(DIALOGUE_KEY)) ?? 'lilac'
  } catch {
    return 'lilac'
  }
}

const listeners = new Set<() => void>()

function apply(): void {
  document.documentElement.dataset.theme = getTheme()
  document.documentElement.dataset.dialogue = getDialogueColor()
  for (const l of listeners) l()
}

/** Call once per window, before drawing (not in the hidden print window: paper is always white). */
export function startTheme(mainWindow: boolean): void {
  apply()
  if (mainWindow) void api().setDarkFrame(getTheme() === 'charcoal')
  // Another Foliant window changed it.
  window.addEventListener('storage', (e) => (e.key === KEY || e.key === DIALOGUE_KEY) && apply())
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

export function setDialogueColor(c: DialogueColor): void {
  try {
    localStorage.setItem(DIALOGUE_KEY, c)
  } catch {
    /* ignore */
  }
  apply()
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
export const useTheme = (): Theme => useSyncExternalStore(subscribe, getTheme)
export const useDialogueColor = (): DialogueColor => useSyncExternalStore(subscribe, getDialogueColor)
