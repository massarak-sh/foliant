/**
 * Which old backups to remove. Keeps:
 *  - the newest `keepLast` backups, and
 *  - the newest backup of each calendar day for the last `keepDailyDays` days.
 * The newest backup is never removed. Used for local backups and for Google Drive.
 */
export function backupsToRemove<T extends { time: number }>(
  items: T[],
  keepLast: number,
  keepDailyDays: number,
  now = Date.now()
): T[] {
  const sorted = [...items].sort((a, b) => b.time - a.time)
  const keep = new Set<T>(sorted.slice(0, Math.max(1, keepLast)))
  const seenDays = new Set<string>()
  const oldest = startOfDay(now) - (keepDailyDays - 1) * 86_400_000
  for (const it of sorted) {
    if (keepDailyDays <= 0 || it.time < oldest) continue
    const d = dayKey(it.time)
    if (seenDays.has(d)) continue
    seenDays.add(d)
    keep.add(it)
  }
  return sorted.filter((it) => !keep.has(it))
}

function startOfDay(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

function dayKey(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

/** "2026-12-04 18-30-05" in local time: sorts correctly and is allowed in Windows file names. */
export function fileStamp(d = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`
}

/** Reads the time back from a backup file name made with `fileStamp`. */
export function parseFileStamp(name: string): number | null {
  const m = /(\d{4})-(\d{2})-(\d{2}) (\d{2})-(\d{2})-(\d{2})(?:-\d+)?\.zip$/i.exec(name)
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m.map(Number)
  return new Date(y, mo - 1, d, h, mi, s).getTime()
}
