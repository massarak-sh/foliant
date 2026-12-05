import type { DayStats, SessionRecord } from './types'
import { dayKey } from './text'

/** One bar of the history chart: a day, or a week when looking at a whole year. */
export interface Period {
  /** First day of the period, YYYY-MM-DD. */
  key: string
  /** Last day of the period (same as key for days). */
  end: string
  added: number
  removed: number
  /** Manuscript length at the end of the period; null before the first recorded day. */
  total: number | null
  chars: number | null
}

export function parseDay(key: string): Date {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export function addDays(key: string, n: number): string {
  const d = parseDay(key)
  d.setDate(d.getDate() + n)
  return dayKey(d)
}

/** Every day from `days - 1` days ago up to `today`, with totals carried over days with no writing. */
export function dailySeries(days: Record<string, DayStats>, count: number, today = dayKey()): Period[] {
  const start = addDays(today, -(count - 1))
  // Manuscript length on the start day = the last recorded total before it.
  let total: number | null = null
  let chars: number | null = null
  for (const k of Object.keys(days).sort()) {
    if (k >= start) break
    total = days[k].total
    chars = days[k].chars ?? chars
  }
  const out: Period[] = []
  for (let i = 0; i < count; i++) {
    const key = addDays(start, i)
    const d = days[key]
    if (d) {
      total = d.total
      chars = d.chars ?? chars
    }
    out.push({ key, end: key, added: d?.added ?? 0, removed: d?.removed ?? 0, total, chars })
  }
  return out
}

/** Weeks (Monday to Sunday) covering the last `weeks` weeks up to today. */
export function weeklySeries(days: Record<string, DayStats>, weeks: number, today = dayKey()): Period[] {
  const t = parseDay(today)
  const monday = addDays(today, -((t.getDay() + 6) % 7))
  const first = addDays(monday, -7 * (weeks - 1))
  const span = Math.round((parseDay(today).getTime() - parseDay(first).getTime()) / 86400000) + 1
  const daily = dailySeries(days, span, today)
  const out: Period[] = []
  for (let i = 0; i < daily.length; i += 7) {
    const chunk = daily.slice(i, i + 7)
    const last = chunk[chunk.length - 1]
    out.push({
      key: chunk[0].key,
      end: last.key,
      added: chunk.reduce((s, d) => s + d.added, 0),
      removed: chunk.reduce((s, d) => s + d.removed, 0),
      total: last.total,
      chars: last.chars
    })
  }
  return out
}

export interface Summary {
  /** Net words over the last 7 days (today included). */
  week: number
  /** Net words since the 1st of this month. */
  month: number
  /** Average net words on the days you wrote, over the last 30 days. */
  average: number
  daysWritten30: number
  best: { day: string; added: number } | null
  /** Days in a row with new words, ending today (or yesterday, if nothing yet today). */
  streak: number
}

const net = (d?: DayStats): number => (d ? d.added - d.removed : 0)

export function summarize(days: Record<string, DayStats>, today = dayKey()): Summary {
  let week = 0
  for (let i = 0; i < 7; i++) week += net(days[addDays(today, -i)])
  let month = 0
  const monthStart = today.slice(0, 8) + '01'
  for (const [k, d] of Object.entries(days)) if (k >= monthStart && k <= today) month += net(d)
  let sum = 0
  let written = 0
  for (let i = 0; i < 30; i++) {
    const d = days[addDays(today, -i)]
    if (d && (d.added > 0 || d.removed > 0)) {
      sum += net(d)
      written++
    }
  }
  let best: Summary['best'] = null
  for (const [k, d] of Object.entries(days)) if (d.added > 0 && (!best || d.added > best.added)) best = { day: k, added: d.added }
  let streak = 0
  let k = (days[today]?.added ?? 0) > 0 ? today : addDays(today, -1)
  while ((days[k]?.added ?? 0) > 0) {
    streak++
    k = addDays(k, -1)
  }
  return { week, month, average: written ? Math.round(sum / written) : 0, daysWritten30: written, best, streak }
}

export function sessionMinutes(s: SessionRecord): number {
  return Math.max(0, Math.round((Date.parse(s.end) - Date.parse(s.start)) / 60000))
}

/** Rounds a chart's top value up to a clean number and gives evenly spaced ticks up to it. */
export function niceTicks(max: number, count = 4): number[] {
  if (max <= 0) return [0]
  const raw = max / count
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag
  const top = Math.ceil(max / step) * step
  const out: number[] = []
  for (let v = 0; v <= top + step / 2; v += step) out.push(Math.round(v))
  return out
}
