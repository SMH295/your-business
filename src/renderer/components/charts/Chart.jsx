import React, { useLayoutEffect, useRef, useState } from 'react'
import { useT } from '../../LanguageContext'

// Dibuja lo que entrega analytics/catalog.js. fmt(valor, unidad) y label(kind, key) los pone Insights.jsx.
const ink = { fill: 'var(--viz-ink)', fontSize: 11 }
const niceMax = (v) => { if (!(v > 0)) return 1; const p = 10 ** Math.floor(Math.log10(v)); return [1, 2, 2.5, 5, 10].find((k) => k * p >= v) * p }

function useWidth() {
  const ref = useRef(null)
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    setW(Math.floor(ref.current.getBoundingClientRect().width))
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

function Tip({ x, w, children }) {
  return (
    <div role="status" className="absolute top-0 z-10 pointer-events-none rounded-lg bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 text-xs px-2.5 py-1.5 shadow-lg whitespace-nowrap"
      style={x > w / 2 ? { right: w - x + 10 } : { left: x + 10 }}>{children}</div>
  )
}

// Barras horizontales: nombres largos (productos, categorías, cajas).
function HBars({ c, fmt, label, onFilter }) {
  const { t } = useT()
  const max = Math.max(...c.rows.map((r) => Math.abs(r.value)), 1e-9)
  return (
    <ul className="space-y-1">
      {c.rows.map((r) => {
        const name = label(r.kind, r.key)
        const tip = `${name}: ${fmt(r.value, c.unit)}${r.prev !== undefined ? ` · ${t('ins.before')}: ${fmt(r.prev ?? 0, c.unit)}` : ''}${r.acc !== undefined ? ` · ${t('ins.acc')}: ${fmt(r.acc, 'pct')}` : ''}`
        return (
          <li key={r.key}>
            <button type="button" disabled={!onFilter} onClick={() => onFilter(r.filter)} title={tip} aria-label={tip}
              className="w-full grid grid-cols-[minmax(0,9rem)_1fr] items-center gap-3 rounded px-1 py-1 text-left hover:bg-gray-50 dark:hover:bg-gray-700/50 disabled:cursor-default">
              <span className="truncate text-xs text-gray-700 dark:text-gray-200">{name}</span>
              <span className="flex items-center gap-2 min-w-0">
                <span className="h-3.5 rounded-r shrink-0" style={{ width: `${(Math.abs(r.value) / max) * 72}%`, minWidth: r.value ? 2 : 0, background: r.value < 0 ? 'var(--viz-down)' : 'var(--viz)' }} />
                <span className="text-xs tabular-nums text-gray-600 dark:text-gray-300 whitespace-nowrap">{fmt(r.value, c.unit)}</span>
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

const H = 190, PAD = { l: 52, r: 12, t: 12, b: 24 }
const scaleY = (min, max) => (v) => PAD.t + (1 - (v - min) / (max - min)) * (H - PAD.t - PAD.b)
function Grid({ w, min = 0, max, unit, fmt }) {
  const y = scaleY(min, max)
  const ticks = min < 0 ? [min, 0, max] : [0, max / 2, max]
  return ticks.map((v) => (
    <g key={v}>
      <line x1={PAD.l} x2={w - PAD.r} y1={y(v)} y2={y(v)} stroke={v === 0 ? 'var(--viz-axis)' : 'var(--viz-grid)'} />
      <text x={PAD.l - 6} y={y(v) + 4} textAnchor="end" style={ink}>{fmt(v, unit, true)}</text>
    </g>
  ))
}

// Columnas: tiempo, horas y días de la semana.
function Columns({ c, fmt, label, onFilter, w }) {
  const [at, setAt] = useState(null)
  const vals = c.rows.map((r) => r.value ?? 0)
  const lowest = Math.min(...vals)
  const max = c.unit === 'pct' ? 1 : niceMax(Math.max(...vals)), min = lowest < 0 ? -niceMax(-lowest) : 0
  const y = scaleY(min, max)
  const band = (w - PAD.l - PAD.r) / c.rows.length, bw = Math.min(24, Math.max(2, band - 2))
  const every = Math.ceil(46 / band)
  const r = at === null ? null : c.rows[at]
  return (
    <>
      <svg width={w} height={H} onMouseLeave={() => setAt(null)} className="block">
        <Grid {...{ w, min, max, fmt }} unit={c.unit} />
        {c.rows.map((d, i) => {
          const x = PAD.l + band * i, v = d.value ?? 0, top = Math.min(y(v), y(0)), h = Math.abs(y(v) - y(0)), k = Math.min(4, h, bw / 2)
          const cx = x + (band - bw) / 2
          const act = onFilter && d.filter ? () => onFilter(d.filter) : undefined
          return (
            <g key={d.key} tabIndex={0} role={act ? 'button' : 'img'} aria-label={`${label(d.kind, d.key, true)}: ${fmt(v, c.unit)}`}
              onMouseEnter={() => setAt(i)} onFocus={() => setAt(i)} onBlur={() => setAt(null)} onClick={act}
              onKeyDown={(e) => { if (act && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); act() } }}
              style={{ cursor: act ? 'pointer' : 'default', outline: 'none' }}>
              <rect x={x} y={PAD.t} width={band} height={H - PAD.t - PAD.b} fill={at === i ? 'var(--viz-grid)' : 'transparent'} opacity={0.6} />
              {h > 0 && (v > 0
                ? <path d={`M${cx},${top + h}V${top + k}q0,${-k} ${k},${-k}h${bw - 2 * k}q${k},0 ${k},${k}V${top + h}Z`} fill="var(--viz)" />
                : <rect x={cx} y={top} width={bw} height={h} fill="var(--viz-down)" />)}
              {i % every === 0 && <text x={x + band / 2} y={H - 8} textAnchor="middle" style={ink}>{label(d.kind, d.key)}</text>}
            </g>
          )
        })}
      </svg>
      {r && <Tip x={PAD.l + band * (at + 0.5)} w={w}><b>{fmt(r.value ?? 0, c.unit)}</b> <span className="opacity-75">{label(r.kind, r.key, true)}</span></Tip>}
    </>
  )
}

// Línea: serie actual, período anterior (gris) y pronóstico con su rango.
function Line({ c, fmt, label, w }) {
  const { t } = useT()
  const [at, setAt] = useState(null)
  const future = c.future ?? []
  const pts = [...c.points, ...future]
  const n = pts.length, k = c.points.length
  const ys = pts.flatMap((p) => [p.y, p.high]).concat((c.prev ?? []).map((p) => p.y)).filter((v) => v != null)
  const lowest = Math.min(...ys, 0)
  const max = c.unit === 'pct' ? 1 : niceMax(Math.max(...ys, 0)), min = lowest < 0 ? -niceMax(-lowest) : 0
  const x = (i) => (n === 1 ? (PAD.l + w - PAD.r) / 2 : PAD.l + (i / (n - 1)) * (w - PAD.l - PAD.r))
  const y = scaleY(min, max)
  // Un hueco (día sin dato) corta la línea en vez de inventar un valor.
  const path = (list, off = 0) => list.map((p, i) => (p.y == null ? '' : `${i && list[i - 1].y != null ? 'L' : 'M'}${x(i + off)},${y(p.y)}`)).join('')
  const edge = (key) => future.map((p, i) => `${x(k + i)},${y(p[key])}`)
  const band = future.length ? `M${edge('high').join('L')}L${edge('low').reverse().join('L')}Z` : ''
  const steps = Math.min(n, Math.max(2, Math.floor(w / 110)))
  const ticks = [...new Set(Array.from({ length: steps }, (_, i) => Math.round((i / Math.max(1, steps - 1)) * (n - 1))))]
  const clampAt = (i) => Math.max(0, Math.min(n - 1, i))
  const move = (e) => { const b = e.currentTarget.getBoundingClientRect(); setAt(clampAt(Math.round(((e.clientX - b.left - PAD.l) / (w - PAD.l - PAD.r)) * (n - 1)))) }
  const p = at === null ? null : pts[at]
  const unit = p?.low !== undefined && c.unit === 'money' ? 'about' : c.unit
  return (
    <>
      <svg width={w} height={H} className="block" tabIndex={0} role="img" aria-label={t('ins.lineAria')} onMouseMove={move} onMouseLeave={() => setAt(null)} onBlur={() => setAt(null)}
        onKeyDown={(e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); setAt((a) => clampAt((a ?? (d > 0 ? -1 : n)) + d)) } }}>
        <Grid {...{ w, min, max, fmt }} unit={c.unit} />
        {band && <path d={band} fill="var(--viz)" opacity={0.14} />}
        {c.prev && <path d={path(c.prev)} fill="none" stroke="var(--viz-ref)" strokeWidth={1.5} strokeLinejoin="round" />}
        <path d={path(c.points)} fill="none" stroke="var(--viz)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {c.points.map((q, i) => q.y != null && c.points[i - 1]?.y == null && c.points[i + 1]?.y == null && <circle key={q.x} cx={x(i)} cy={y(q.y)} r={3} fill="var(--viz)" />)}
        {future.length > 0 && <path d={path([c.points.at(-1), ...future], k - 1)} fill="none" stroke="var(--viz)" strokeWidth={2} strokeDasharray="5 4" strokeLinejoin="round" />}
        {p && <line x1={x(at)} x2={x(at)} y1={PAD.t} y2={H - PAD.b} stroke="var(--viz-axis)" />}
        {p?.y != null && <circle cx={x(at)} cy={y(p.y)} r={4.5} fill="var(--viz)" stroke="var(--viz-surface)" strokeWidth={2} />}
        {ticks.map((i) => <text key={i} x={x(i)} y={H - 8} textAnchor={i === 0 && n > 1 ? 'start' : i === n - 1 && n > 1 ? 'end' : 'middle'} style={ink}>{label(c.by, pts[i].x)}</text>)}
      </svg>
      {p && (
        <Tip x={x(at)} w={w}>
          <div className="opacity-75">{label(c.by, p.x, true)}</div>
          <div><b>{p.y == null ? '—' : fmt(p.y, unit)}</b>{p.low !== undefined && <span className="opacity-75"> ({fmt(p.low, unit)} – {fmt(p.high, unit)})</span>}</div>
          {c.prev?.[at] && <div className="opacity-75">{t('ins.before')}: {fmt(c.prev[at].y, c.unit)}</div>}
        </Tip>
      )}
      {(c.prev || band) && (
        <div className="flex flex-wrap gap-4 mt-1 text-xs text-gray-600 dark:text-gray-300">
          <span><i className="inline-block w-4 h-0.5 align-middle mr-1.5" style={{ background: 'var(--viz)' }} />{t(band ? 'ins.sold' : 'ins.now')}</span>
          {c.prev && <span><i className="inline-block w-4 h-0.5 align-middle mr-1.5" style={{ background: 'var(--viz-ref)' }} />{t('ins.before')}</span>}
          {band && <span><i className="inline-block w-4 align-middle mr-1.5 border-t-2 border-dashed" style={{ borderColor: 'var(--viz)' }} />{t('ins.predicted')}</span>}
          {band && <span><i className="inline-block w-4 h-2.5 align-middle mr-1.5 opacity-20" style={{ background: 'var(--viz)' }} />{t('ins.likely')}</span>}
        </div>
      )}
    </>
  )
}

function Heat({ c, fmt, label, onFilter }) {
  const { t } = useT()
  const max = Math.max(...c.rows.flatMap((r) => r.cells), 1)
  const every = Math.ceil(c.hours.length / 8)
  return (
    <div className="overflow-x-auto">
      <table className="w-full table-fixed border-separate" style={{ borderSpacing: 2, minWidth: 40 + c.hours.length * 16 }}>
        <colgroup><col style={{ width: 40 }} />{c.hours.map((h) => <col key={h} />)}</colgroup>
        <tbody>
          {c.rows.map((r) => (
            <tr key={r.dow}>
              <th scope="row" className="text-xs font-normal text-left pr-2 text-gray-600 dark:text-gray-300 whitespace-nowrap">{label('dow', r.dow)}</th>
              {r.cells.map((v, i) => {
                const tip = `${label('dow', r.dow, true)}, ${label('hour', c.hours[i], true)}: ${fmt(v, c.unit)}`
                return (
                  <td key={i} className="p-0">
                    <button type="button" title={tip} aria-label={tip} disabled={!onFilter} onClick={() => onFilter({ dow: r.dow, hour: c.hours[i] })}
                      className="block w-full h-5 rounded-sm hover:ring-2 hover:ring-gray-500 focus:ring-2 focus:ring-gray-500 outline-none"
                      style={{ background: v ? `rgba(var(--viz-cell), ${0.12 + 0.88 * (v / max)})` : 'var(--viz-grid)', opacity: v ? 1 : 0.5, minWidth: 14 }} />
                  </td>
                )
              })}
            </tr>
          ))}
          <tr>
            <td />
            {c.hours.map((h, i) => (i % every === 0
              ? <td key={h} colSpan={Math.min(every, c.hours.length - i)} className="text-[10px] text-left text-gray-500 dark:text-gray-400 whitespace-nowrap">{label('hour', h)}</td>
              : null))}
          </tr>
        </tbody>
      </table>
      <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{t('ins.heatHint')}</p>
    </div>
  )
}

function Scatter({ c, fmt, label, onFilter, w }) {
  const { t } = useT()
  const [at, setAt] = useState(null)
  const mx = niceMax(Math.max(...c.points.map((p) => p.x))), lowest = Math.min(...c.points.map((p) => p.y), 0), min = lowest < 0 ? Math.max(lowest * 1.1, -1) : 0
  const yy = scaleY(min, 1), y = (v) => yy(Math.max(v, min))
  const x = (v) => PAD.l + (v / mx) * (w - PAD.l - PAD.r - 10)
  const p = at === null ? null : c.points[at]
  return (
    <>
      <svg width={w} height={H + 16} className="block">
        <Grid {...{ w, min, max: 1, fmt }} unit="pct" />
        {[0, mx / 2, mx].map((v) => <text key={v} x={x(v)} y={H - 8} textAnchor="middle" style={ink}>{fmt(v, 'count', true)}</text>)}
        <text x={w - PAD.r} y={H + 10} textAnchor="end" style={ink}>{t('ins.m.units')} →</text>
        <text x={4} y={10} style={ink}>{t('ins.m.margin')}</text>
        {c.points.map((q, i) => (
          <g key={q.key} tabIndex={0} role="button" aria-label={`${label('product', q.key)}: ${fmt(q.x, 'count')}, ${fmt(q.y, 'pct')}`} style={{ cursor: onFilter ? 'pointer' : 'default', outline: 'none' }}
            onMouseEnter={() => setAt(i)} onMouseLeave={() => setAt(null)} onFocus={() => setAt(i)} onBlur={() => setAt(null)}
            onClick={() => onFilter?.(q.filter)} onKeyDown={(e) => { if (e.key === 'Enter') onFilter?.(q.filter) }}>
            <circle cx={x(q.x)} cy={y(q.y)} r={12} fill="transparent" />
            <circle cx={x(q.x)} cy={y(q.y)} r={at === i ? 7 : 5} fill={q.y < 0 ? 'var(--viz-down)' : 'var(--viz)'} stroke="var(--viz-surface)" strokeWidth={2} />
          </g>
        ))}
      </svg>
      {p && <Tip x={x(p.x)} w={w}><b>{label('product', p.key)}</b><div className="opacity-75">{t('ins.m.units')}: {fmt(p.x, 'count')} · {t('ins.m.margin')}: {fmt(p.y, 'pct')}</div></Tip>}
      <p className="text-xs text-gray-500 dark:text-gray-400">{t('ins.scatterHint')}</p>
    </>
  )
}

function Change({ c, fmt, label, onFilter }) {
  const { t } = useT()
  const max = Math.max(...c.rows.map((r) => Math.abs(r.value)), 1)
  return (
    <ul className="space-y-1">
      {c.rows.map((r) => (
        <li key={r.key}>
          <button type="button" disabled={!onFilter} onClick={() => onFilter(r.filter)} title={`${t('ins.before')}: ${r.before} · ${t('ins.now')}: ${r.now}`}
            className="w-full grid grid-cols-[minmax(0,9rem)_1fr_3rem] items-center gap-3 rounded px-1 py-1 text-left hover:bg-gray-50 dark:hover:bg-gray-700/50 disabled:cursor-default">
            <span className="truncate text-xs text-gray-700 dark:text-gray-200">{label('product', r.key)}</span>
            <span className="grid grid-cols-2 h-3.5">
              <span className="flex justify-end border-r border-gray-300 dark:border-gray-600">{r.value < 0 && <i className="block h-full rounded-l" style={{ width: `${(-r.value / max) * 100}%`, background: 'var(--viz-down)' }} />}</span>
              <span>{r.value > 0 && <i className="block h-full rounded-r" style={{ width: `${(r.value / max) * 100}%`, background: 'var(--viz)' }} />}</span>
            </span>
            <span className="text-xs tabular-nums text-right text-gray-600 dark:text-gray-300">{r.value > 0 ? '▲' : r.value < 0 ? '▼' : ''} {fmt(Math.abs(r.value), 'count')}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

// Los mismos datos del gráfico en forma de tabla.
function toTable(c, { fmt, label, t }) {
  const prev = c.prev || c.rows?.some((r) => r.prev !== undefined)
  const head = ['', t('ins.now'), ...(prev ? [t('ins.before')] : [])]
  switch (c.type) {
    case 'table': return { cols: c.cols.map((k) => t(`ins.col.${k}`)), rows: c.rows.map((r) => r.cells.map((x) => fmt(x.v, x.f))) }
    case 'bars': return { cols: head, rows: c.rows.map((r) => [label(r.kind, r.key, true), fmt(r.value ?? 0, c.unit), ...(prev ? [fmt(r.prev ?? 0, c.unit)] : [])]) }
    case 'line': return {
      cols: [...head, ...(c.future ? [t('ins.likely')] : [])],
      rows: [...c.points, ...(c.future ?? [])].map((p, i) => [label(c.by, p.x, true), p.y == null ? '—' : fmt(p.y, c.unit),
        ...(c.prev ? [fmt(c.prev[i].y, c.unit)] : []), ...(c.future ? [p.low === undefined ? '' : `${fmt(p.low, c.unit)} – ${fmt(p.high, c.unit)}`] : [])]),
    }
    case 'heat': return { cols: ['', ...c.hours.map((h) => label('hour', h))], rows: c.rows.map((r) => [label('dow', r.dow), ...r.cells.map((v) => fmt(v, c.unit, true))]) }
    case 'scatter': return { cols: ['', t('ins.m.units'), t('ins.m.margin')], rows: c.points.map((p) => [label('product', p.key), fmt(p.x, 'count'), fmt(p.y, 'pct')]) }
    default: return { cols: ['', t('ins.before'), t('ins.now')], rows: c.rows.map((r) => [label('product', r.key), r.before, r.now]) }
  }
}

function DataTable({ cols, rows }) {
  return (
    <div className="overflow-auto max-h-72">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-white dark:bg-gray-800">
          <tr>{cols.map((h, i) => <th key={i} scope="col" className={`py-1.5 px-1 font-medium text-gray-500 dark:text-gray-400 ${i ? 'text-right' : 'text-left'}`}>{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
          {rows.map((r, j) => <tr key={j}>{r.map((v, i) => <td key={i} className={`py-1.5 px-1 text-gray-800 dark:text-gray-200 ${i ? 'text-right tabular-nums' : ''}`}>{v}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  )
}

const VIEWS = { line: Line, heat: Heat, scatter: Scatter, change: Change }

export default function Chart({ c, fmt, label, onFilter, asTable }) {
  const { t } = useT()
  const [ref, w] = useWidth()
  const empty = (c.rows ?? c.points ?? []).length === 0
  const View = VIEWS[c.type] ?? (['product', 'category', 'device'].includes(c.rows?.[0]?.kind) ? HBars : Columns)
  return (
    <div ref={ref} className="viz relative">
      {empty ? <p className="text-sm text-gray-500 dark:text-gray-400 py-6 text-center">{t('ins.nothing')}</p>
        : asTable || c.type === 'table' ? <DataTable {...toTable(c, { fmt, label, t })} />
        : w > 0 && <View {...{ c, fmt, label, onFilter, w }} />}
    </div>
  )
}
