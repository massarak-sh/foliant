/**
 * Language versions were removed from the app (Dec 2026). What is left is how file names are read:
 * a project that has translation files keeps them untouched on disk, and these helpers make sure
 * they are never mistaken for scenes.
 *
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
