import { useEffect, useMemo, useRef, useState } from 'react'
import type { BinderFile, BinderItem, SessionRecord, StatsFile } from '../../../shared/types'
import { dailySeries, niceTicks, parseDay, sessionMinutes, summarize, weeklySeries, type Period } from '../../../shared/stats'
import { dayKey } from '../../../shared/text'
import { totalWords } from '../../../shared/binder'
import { api } from '../api'
import { Icon } from './Icon'

interface Props {
  projectPath: string
  binder: BinderFile
  counts: Record<string, { words: number; chars: number }>
  goal: number
  session: { added: number; removed: number }
  onClose: () => void
}

type Tab = 'history' | 'sessions' | 'chapters'
type Range = 14 | 30 | 90 | 365

const fmt = (n: number): string => n.toLocaleString()
const signed = (n: number): string => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toLocaleString()
const compact = (n: number): string => (Math.abs(n) >= 10000 ? `${Math.round(n / 1000)}K` : n.toLocaleString())
const dayLabel = (key: string, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }): string =>
  parseDay(key).toLocaleDateString([], opts)
const periodLabel = (p: Period): string =>
  p.key === p.end ? dayLabel(p.key, { weekday: 'short', day: 'numeric', month: 'short' }) : `${dayLabel(p.key)} – ${dayLabel(p.end)}`

export function StatsDialog({ projectPath, binder, counts, goal, session, onClose }: Props): React.JSX.Element {
  const [data, setData] = useState<{ stats: StatsFile; sessions: SessionRecord[] } | null>(null)
  const [tab, setTab] = useState<Tab>('history')
  const [range, setRange] = useState<Range>(30)

  useEffect(() => {
    void api().getStats(projectPath).then(setData)
  }, [projectPath])
  useEffect(() => {
    const k = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  const days = data?.stats.days ?? {}
  const series = useMemo(() => (range === 365 ? weeklySeries(days, 53) : dailySeries(days, range)), [days, range])
  const sum = useMemo(() => summarize(days), [days])
  const today = days[dayKey()]
  const manuscript = binder.manuscript.reduce((s, it) => s + totalWords(it, counts), 0)
  const manuscriptChars = binder.manuscript.reduce((s, it) => s + totalChars(it, counts), 0)
  const todayNet = today ? today.added - today.removed : 0

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal stats" onMouseDown={(e) => e.stopPropagation()} data-testid="stats-dialog">
        <div className="stats-head">
          <h3>Statistics</h3>
          <div className="segmented">
            <button className={tab === 'history' ? 'on' : ''} onClick={() => setTab('history')}>History</button>
            <button className={tab === 'sessions' ? 'on' : ''} onClick={() => setTab('sessions')} data-testid="stats-tab-sessions">Sessions</button>
            <button className={tab === 'chapters' ? 'on' : ''} onClick={() => setTab('chapters')} data-testid="stats-tab-chapters">By chapter</button>
          </div>
          <span className="grow" />
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </div>

        {tab === 'history' && (
          <>
            <div className="tiles">
              <Tile label="Manuscript" value={`${fmt(manuscript)} words`} sub={`${fmt(manuscriptChars)} characters`} />
              <Tile
                label="Today"
                value={`${signed(todayNet)} net`}
                sub={<><span className="plus">+{fmt(today?.added ?? 0)}</span> <span className="minus">−{fmt(today?.removed ?? 0)}</span>{goal > 0 ? ` · goal ${fmt(goal)}` : ''}</>}
              />
              <Tile label="This session" value={`${signed(session.added - session.removed)} net`} sub={<><span className="plus">+{fmt(session.added)}</span> <span className="minus">−{fmt(session.removed)}</span></>} />
              <Tile label="Last 7 days" value={`${signed(sum.week)} net`} sub={`This month: ${signed(sum.month)}`} />
              <Tile label="Daily average" value={fmt(sum.average)} sub={`on ${sum.daysWritten30} of the last 30 days`} />
              <Tile label="Streak" value={`${sum.streak} day${sum.streak === 1 ? '' : 's'}`} sub={sum.best ? `Best day: +${fmt(sum.best.added)} (${dayLabel(sum.best.day)})` : 'Days in a row with new words'} />
            </div>
            <div className="row stats-range">
              <div className="segmented">
                {([14, 30, 90, 365] as Range[]).map((r) => (
                  <button key={r} className={range === r ? 'on' : ''} onClick={() => setRange(r)}>
                    {r === 14 ? '2 weeks' : r === 30 ? 'Month' : r === 90 ? '3 months' : 'Year'}
                  </button>
                ))}
              </div>
            </div>
            <h4 className="chart-title">Words written and cut {range === 365 ? 'per week' : 'per day'}</h4>
            <div className="legend">
              <span><i className="sw plus-bg" /> Written</span>
              <span><i className="sw minus-bg" /> Cut</span>
            </div>
            <WritingChart series={series} />
            <h4 className="chart-title">Manuscript length</h4>
            <LengthChart series={series} />
            <details className="day-table">
              <summary>Show as a table</summary>
              <table className="stats-table">
                <thead>
                  <tr><th>{range === 365 ? 'Week' : 'Day'}</th><th>Written</th><th>Cut</th><th>Net</th><th>Manuscript</th></tr>
                </thead>
                <tbody>
                  {[...series].reverse().map((p) => (
                    <tr key={p.key}>
                      <td>{periodLabel(p)}</td>
                      <td className="plus">+{fmt(p.added)}</td>
                      <td className="minus">−{fmt(p.removed)}</td>
                      <td>{signed(p.added - p.removed)}</td>
                      <td>{p.total === null ? '' : fmt(p.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </>
        )}

        {tab === 'sessions' && <Sessions sessions={data?.sessions ?? []} />}
        {tab === 'chapters' && <Chapters binder={binder} counts={counts} total={manuscript} />}
      </div>
    </div>
  )
}

function Tile({ label, value, sub }: { label: string; value: string; sub: React.ReactNode }): React.JSX.Element {
  return (
    <div className="tile">
      <div className="tile-label">{label}</div>
      <div className="tile-value">{value}</div>
      <div className="tile-sub">{sub}</div>
    </div>
  )
}

function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    setW(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

const PAD = { left: 48, right: 16, top: 12, bottom: 26 }

/** Bars up for words written, down for words cut, from one baseline. */
function WritingChart({ series }: { series: Period[] }): React.JSX.Element {
  const [ref, width] = useWidth()
  const [hover, setHover] = useState<number | null>(null)
  const height = 210
  const maxUp = Math.max(0, ...series.map((p) => p.added))
  const maxDown = Math.max(0, ...series.map((p) => p.removed))
  const up = niceTicks(Math.max(maxUp, 10), 3)
  const down = maxDown > 0 ? niceTicks(maxDown, maxDown > maxUp / 2 ? 3 : 1) : [0]
  const top = up[up.length - 1]
  const bottom = down[down.length - 1]
  const plotH = height - PAD.top - PAD.bottom
  const zeroY = PAD.top + (plotH * top) / (top + bottom || 1)
  const y = (v: number): number => zeroY - (v / (top + bottom || 1)) * plotH
  const plotW = Math.max(0, width - PAD.left - PAD.right)
  const band = series.length ? plotW / series.length : 0
  const barW = Math.max(2, Math.min(24, band - 2))
  const labelEvery = Math.ceil(series.length / Math.max(1, Math.floor(plotW / 70)))
  const r = Math.min(4, barW / 2)

  const bar = (x: number, v: number, dir: 1 | -1): string => {
    const h = Math.abs(y(v) - zeroY)
    if (h < 0.5) return ''
    const rr = Math.min(r, h)
    if (dir === 1) {
      const t = zeroY - h
      return `M${x},${zeroY}V${t + rr}Q${x},${t} ${x + rr},${t}H${x + barW - rr}Q${x + barW},${t} ${x + barW},${t + rr}V${zeroY}Z`
    }
    const b = zeroY + h
    return `M${x},${zeroY}V${b - rr}Q${x},${b} ${x + rr},${b}H${x + barW - rr}Q${x + barW},${b} ${x + barW},${b - rr}V${zeroY}Z`
  }
  const hp = hover !== null ? series[hover] : null

  return (
    <div className="chart" ref={ref} onMouseLeave={() => setHover(null)} data-testid="writing-chart">
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label="Words written and cut over time">
          {[...up.map((v) => v), ...down.slice(1).map((v) => -v)].map((v) => (
            <g key={v}>
              <line x1={PAD.left} x2={width - PAD.right} y1={y(v)} y2={y(v)} className={v === 0 ? 'axis' : 'grid'} />
              <text x={PAD.left - 8} y={y(v) + 4} className="tick" textAnchor="end">{v < 0 ? '−' : ''}{compact(Math.abs(v))}</text>
            </g>
          ))}
          {series.map((p, i) => {
            const x = PAD.left + i * band + (band - barW) / 2
            return (
              <g key={p.key}>
                {hover === i && <rect x={PAD.left + i * band} y={PAD.top} width={band} height={plotH} className="hover-band" />}
                {p.added > 0 && <path d={bar(x, p.added, 1)} className="bar-plus" />}
                {p.removed > 0 && <path d={bar(x, -p.removed, -1)} className="bar-minus" />}
                {i % labelEvery === 0 && (
                  <text x={PAD.left + i * band + band / 2} y={height - 8} className="tick" textAnchor="middle">{dayLabel(p.key)}</text>
                )}
                <rect x={PAD.left + i * band} y={PAD.top} width={band} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
              </g>
            )
          })}
        </svg>
      )}
      {hp && hover !== null && (
        <div className="chart-tip" style={{ left: Math.min(width - 170, Math.max(0, PAD.left + hover * band + band / 2 - 80)), top: 0 }}>
          <b>{periodLabel(hp)}</b>
          <div><span className="sw plus-bg" /> Written <span className="grow" /> +{fmt(hp.added)}</div>
          <div><span className="sw minus-bg" /> Cut <span className="grow" /> −{fmt(hp.removed)}</div>
          <div>Net <span className="grow" /> {signed(hp.added - hp.removed)}</div>
        </div>
      )}
    </div>
  )
}

/** The manuscript's word count at the end of each day (or week). */
function LengthChart({ series }: { series: Period[] }): React.JSX.Element {
  const [ref, width] = useWidth()
  const [hover, setHover] = useState<number | null>(null)
  const height = 170
  const known = series.map((p, i) => ({ p, i })).filter((d) => d.p.total !== null)
  const max = Math.max(10, ...known.map((d) => d.p.total!))
  const ticks = niceTicks(max, 3)
  const top = ticks[ticks.length - 1]
  const plotH = height - PAD.top - PAD.bottom
  const plotW = Math.max(0, width - PAD.left - PAD.right - 40)
  const step = series.length > 1 ? plotW / (series.length - 1) : 0
  const x = (i: number): number => PAD.left + i * step
  const y = (v: number): number => PAD.top + plotH - (v / top) * plotH
  const line = known.map((d, k) => `${k ? 'L' : 'M'}${x(d.i)},${y(d.p.total!)}`).join('')
  const area = known.length ? `${line}L${x(known[known.length - 1].i)},${y(0)}L${x(known[0].i)},${y(0)}Z` : ''
  const last = known[known.length - 1]
  const labelEvery = Math.ceil(series.length / Math.max(1, Math.floor(plotW / 70)))
  const hp = hover !== null ? series[hover] : null

  return (
    <div
      className="chart"
      ref={ref}
      data-testid="length-chart"
      onMouseLeave={() => setHover(null)}
      onMouseMove={(e) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
        const i = Math.round((e.clientX - r.left - PAD.left) / (step || 1))
        setHover(i >= 0 && i < series.length ? i : null)
      }}
    >
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label="Manuscript length over time">
          {ticks.map((v) => (
            <g key={v}>
              <line x1={PAD.left} x2={PAD.left + plotW} y1={y(v)} y2={y(v)} className={v === 0 ? 'axis' : 'grid'} />
              <text x={PAD.left - 8} y={y(v) + 4} className="tick" textAnchor="end">{compact(v)}</text>
            </g>
          ))}
          {series.map((p, i) => i % labelEvery === 0 && (
            <text key={p.key} x={x(i)} y={height - 8} className="tick" textAnchor="middle">{dayLabel(p.key)}</text>
          ))}
          {known.length > 0 && (
            <>
              <path d={area} className="line-area" />
              <path d={line} className="line" />
              <circle cx={x(last.i)} cy={y(last.p.total!)} r={4} className="line-dot" />
              <text x={x(last.i) + 8} y={y(last.p.total!) + 4} className="end-label">{compact(last.p.total!)}</text>
            </>
          )}
          {hp && hp.total !== null && hover !== null && (
            <>
              <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + plotH} className="crosshair" />
              <circle cx={x(hover)} cy={y(hp.total)} r={4} className="line-dot" />
            </>
          )}
        </svg>
      )}
      {known.length === 0 && <div className="chart-empty muted">Nothing written yet in this period.</div>}
      {hp && hp.total !== null && hover !== null && (
        <div className="chart-tip" style={{ left: Math.min(width - 170, Math.max(0, x(hover) - 80)), top: 0 }}>
          <b>{periodLabel(hp)}</b>
          <div>Words <span className="grow" /> {fmt(hp.total)}</div>
          {hp.chars !== null && <div>Characters <span className="grow" /> {fmt(hp.chars)}</div>}
        </div>
      )}
    </div>
  )
}

function Sessions({ sessions }: { sessions: SessionRecord[] }): React.JSX.Element {
  const list = [...sessions].reverse().slice(0, 100)
  if (!list.length) return <p className="muted center pad">No writing sessions yet. A session lasts from opening the project to closing it.</p>
  return (
    <div className="table-scroll">
      <table className="stats-table" data-testid="sessions-table">
        <thead>
          <tr><th>Date</th><th>Time</th><th>Length</th><th>Written</th><th>Cut</th><th>Net</th></tr>
        </thead>
        <tbody>
          {list.map((s) => {
            const st = new Date(s.start)
            const en = new Date(s.end)
            const m = sessionMinutes(s)
            const t = (d: Date): string => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            return (
              <tr key={s.start}>
                <td>{st.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: st.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })}</td>
                <td>{t(st)} – {t(en)}</td>
                <td>{m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`}</td>
                <td className="plus">+{fmt(s.added)}</td>
                <td className="minus">−{fmt(s.removed)}</td>
                <td>{signed(s.added - s.removed)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="hint">Time is from the first to the last change in the session.</p>
    </div>
  )
}

function totalChars(item: BinderItem, counts: Record<string, { chars: number }>): number {
  let n = counts[item.id]?.chars ?? 0
  for (const c of item.children) n += totalChars(c, counts)
  return n
}

function Chapters({ binder, counts, total }: { binder: BinderFile; counts: Record<string, { words: number; chars: number }>; total: number }): React.JSX.Element {
  const rows: { item: BinderItem; depth: number }[] = []
  const walk = (items: BinderItem[], depth: number): void => {
    for (const it of items) {
      rows.push({ item: it, depth })
      walk(it.children, depth + 1)
    }
  }
  walk(binder.manuscript, 0)
  return (
    <div className="table-scroll">
      <table className="stats-table chapters" data-testid="chapters-table">
        <thead>
          <tr><th>Item</th><th>Words</th><th>Characters</th><th>Share</th></tr>
        </thead>
        <tbody>
          {rows.map(({ item, depth }) => {
            const w = totalWords(item, counts)
            const share = total ? (w / total) * 100 : 0
            return (
              <tr key={item.id} className={item.children.length ? 'parent' : ''}>
                <td style={{ paddingLeft: 8 + depth * 18 }}>{item.title}</td>
                <td>{fmt(w)}</td>
                <td>{fmt(totalChars(item, counts))}</td>
                <td>
                  <span className="share">
                    <span className="share-bar"><span style={{ width: `${share}%` }} /></span>
                    {share >= 1 || share === 0 ? Math.round(share) : '<1'}%
                  </span>
                </td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr><td>Manuscript</td><td>{fmt(total)}</td><td>{fmt(binder.manuscript.reduce((s, it) => s + totalChars(it, counts), 0))}</td><td /></tr>
        </tfoot>
      </table>
      <p className="hint">Counts for chapters and parts include everything inside them. Trash isn't counted.</p>
    </div>
  )
}
