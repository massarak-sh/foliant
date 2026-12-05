import type { LanguageInfo } from './types'

/**
 * Language versions (translations). The original text of a binder item is docs/<id>.json; its
 * translation into language `xx` is docs/<id>@xx.json. The same "key" (id or id@xx) is used for
 * snapshots, comments and saving, so a translation gets all of that for free.
 */

export const PRIMARY = 'primary'

export function docKey(id: string, lang?: string | null): string {
  return lang && lang !== PRIMARY ? `${id}@${lang}` : id
}

export function baseId(key: string): string {
  const at = key.indexOf('@')
  return at < 0 ? key : key.slice(0, at)
}

export function keyLang(key: string): string {
  const at = key.indexOf('@')
  return at < 0 ? PRIMARY : key.slice(at + 1)
}

export function isDocKey(key: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}(@[A-Za-z0-9-]{1,20})?$/.test(key)
}

/** Common languages offered when adding a translation (any other can be typed in). */
export const COMMON_LANGUAGES: LanguageInfo[] = [
  { code: 'en', name: 'English' },
  { code: 'ru', name: 'Russian' },
  { code: 'pl', name: 'Polish' },
  { code: 'uk', name: 'Ukrainian' },
  { code: 'be', name: 'Belarusian' },
  { code: 'de', name: 'German' },
  { code: 'fr', name: 'French' },
  { code: 'es', name: 'Spanish' },
  { code: 'it', name: 'Italian' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'cs', name: 'Czech' },
  { code: 'nl', name: 'Dutch' },
  { code: 'sv', name: 'Swedish' },
  { code: 'fi', name: 'Finnish' },
  { code: 'lt', name: 'Lithuanian' },
  { code: 'lv', name: 'Latvian' },
  { code: 'et', name: 'Estonian' },
  { code: 'ja', name: 'Japanese' },
  { code: 'zh', name: 'Chinese' },
  { code: 'ko', name: 'Korean' }
]

/** A language code for a name the user typed: a known one, or letters from the name. */
export function codeForName(name: string, taken: string[]): string {
  const known = COMMON_LANGUAGES.find((l) => l.name.toLowerCase() === name.trim().toLowerCase())
  let base = known?.code ?? (name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '').slice(0, 8) || 'lang')
  if (base === PRIMARY) base = 'lang'
  let code = base
  for (let i = 2; taken.includes(code); i++) code = `${base}${i}`
  return code
}

/** The original's display name ("Original" unless renamed, e.g. to "Russian"). */
export function languageName(langs: LanguageInfo[], code: string): string {
  return langs.find((l) => l.code === code)?.name ?? code
}

export function translations(langs: LanguageInfo[]): LanguageInfo[] {
  return langs.filter((l) => l.code !== PRIMARY)
}
