import React, { useCallback, useEffect, useMemo, useState } from 'react'
import Chart from './charts/Chart'
import EmptyState from './ui/EmptyState'
import UpgradeNotice from './ui/UpgradeNotice'
import { useT } from '../LanguageContext'
import { useEntitlements } from '../EntitlementsContext'
import { prepare, dayDate, MEASURES, UNITS } from '../analytics/prepare'
import { context, findAnalysis, defaultPanel, customId, ANALYSES, BUILDER, PERIODS } from '../analytics/catalog'
import { insights as findInsights } from '../analytics/insights'

const GROUPS = ['future', 'sales', 'products', 'profit']
const ICON = { loss: '⚠️', up: '📈', down: '📉', rising: '🚀', falling: '🔻', dayHigh: '⚡', dayLow: '⚡' }
const BUSINESS_WORD = { comidas: 'dish', ropa: 'garment', belleza: 'service' }
const selectClass = 'border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 dark:text-white rounded-md px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary max-w-[12rem]'
const linkClass = 'text-xs font-medium text-primary-dark dark:text-primary'
const par = (v, f) => ({ v, f })

// Cómo se escriben los números, fechas y nombres en pantalla.
function makeFormat(data, lang, t) {
  const loc = lang === 'es' ? 'es-CO' : lang
  const nf = new Intl.NumberFormat(loc, { maximumFractionDigits: 0 }), compact = new Intl.NumberFormat(loc, { notation: 'compact', maximumFractionDigits: 1 })
  const pct = new Intl.NumberFormat(loc, { style: 'percent', maximumFractionDigits: 0 })
  const date = (o) => { const f = new Intl.DateTimeFormat(loc, o); return (d) => f.format(d) }
  const day = [date({ day: 'numeric', month: 'short' }), date({ weekday: 'long', day: 'numeric', month: 'long' })]
  const month = [date({ month: 'short', year: '2-digit' }), date({ month: 'long', year: 'numeric' })]
  const dow = [date({ weekday: 'short' }), date({ weekday: 'long' })]
  const hour = date({ hour: 'numeric' })
  const label = (kind, key, full) => {
    const i = full ? 1 : 0
    switch (kind) {
      case 'product': return data?.names.get(key) ?? key
      case 'category': return key ? data.cats.get(key) ?? key : t('ins.noCat')
      case 'device': return data.devices.find((d) => d.id === key)?.name ?? t('cajas.removedCaja')
      case 'dow': return dow[i](new Date(2026, 0, 4 + key)) // el 4 de enero de 2026 fue domingo
      case 'hour': return hour(new Date(2026, 0, 1, key % 24))
      case 'day': return day[i](dayDate(key))
      case 'week': return full ? t('ins.weekOf').replace('{d}', day[0](dayDate(key))) : day[0](dayDate(key))
      case 'month': return month[i](dayDate(key + '-01'))
      default: return String(key)
    }
  }
  const fmt = (v, f, brief) => {
    const n = brief ? compact : nf
    switch (f) {
      case 'money': return `${v < 0 ? '−' : ''}$${n.format(Math.abs(v))}`
      case 'about': { const k = 10 ** Math.max(0, Math.floor(Math.log10(Math.abs(v) || 1)) - 2); return fmt(Math.round(v / k) * k, 'money', brief) } // estimación: sin falsa exactitud
      case 'pct': return pct.format(v)
      case 'range': return `${nf.format(v[0])} – ${nf.format(v[1])}`
      case 'day': return label('day', v)
      case 'dayLong': return label('day', v, true)
      case 'dow': return label('dow', v, true)
      case 'hour': case 'product': return label(f, v)
      case 'model': case 'cause': return t(`ins.${f}.${v}`)
      default: return n.format(v)
    }
  }
  return { fmt, label }
}

const Pill = ({ on, children, ...p }) => (
  <button type="button" aria-pressed={on} {...p}
    className={`px-3 py-1.5 text-xs rounded-md font-medium whitespace-nowrap ${on ? 'bg-emerald-700 text-white' : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'}`}>{children}</button>
)
const IconButton = ({ label, children, ...p }) => (
  <button type="button" title={label} aria-label={label} {...p} className="w-7 h-7 rounded text-sm text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-30">{children}</button>
)
const Pick = ({ label, value, options, onChange }) => (
  <label className="text-xs font-medium text-gray-600 dark:text-gray-300 space-y-1">
    <span className="block">{label}</span>
    <select value={value} onChange={(e) => onChange(e.target.value)} className={selectClass}>{options.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select>
  </label>
)

export default function Insights({ negocio, onGoTo }) {
  const { t, lang } = useT()
  const { can } = useEntitlements()
  const allowed = can('insights')
  const [raw, setRaw] = useState(null)
  const [error, setError] = useState(false)
  const [filters, setFilters] = useState({ days: 28 })
  const [tab, setTab] = useState('panel')
  const [panel, setPanel] = useState(null) // null = el de fábrica, según el tipo de negocio
  const [open, setOpen] = useState(null)
  const [all, setAll] = useState(false)
  const [build, setBuild] = useState({ measure: 'revenue', by: 'product', chart: 'bars' })

  const load = useCallback(async (force) => {
    const r = await window.api.insights.data(force === true).catch(() => ({ ok: false }))
    if (r.ok) setRaw(r)
    setError(!r.ok)
  }, [])
  useEffect(() => {
    if (!allowed) return
    load()
    window.api.insights.getPanel().then(setPanel)
    window.api.telemetry.track('insights_viewed', {})
  }, [allowed, load])

  const data = useMemo(() => raw && prepare(raw), [raw])
  const ctx = useMemo(() => data && context(data, filters), [data, filters])
  const found = useMemo(() => (ctx ? findInsights(ctx, negocio?.tipo) : []), [ctx, negocio?.tipo])
  const F = useMemo(() => makeFormat(data, lang, t), [data, lang]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!allowed) return (
    <div className="flex-1 overflow-y-auto p-6">
      <UpgradeNotice plan="Negocios" feature={t('ins.title')} description={t('ins.upsell')} onGoToPlan={() => onGoTo('plan')} />
      <ul className="max-w-md mx-auto mt-6 space-y-3 text-sm text-gray-600 dark:text-gray-300">
        {[1, 2, 3, 4].map((n) => <li key={n}>{t(`ins.sell.${n}`)}</li>)}
      </ul>
    </div>
  )

  const items = panel ?? defaultPanel(negocio?.tipo)
  const savePanel = (ids) => { setPanel(ids); window.api.insights.setPanel(ids) }
  const toggle = (id) => savePanel(items.includes(id) ? items.filter((x) => x !== id) : [...items, id])
  const move = (i, d) => { const a = [...items]; [a[i], a[i + d]] = [a[i + d], a[i]]; savePanel(a) }
  const set = (patch) => setFilters((f) => Object.fromEntries(Object.entries({ ...f, ...patch }).filter(([, v]) => v !== undefined)))

  const word = BUSINESS_WORD[negocio?.tipo] ?? 'product'
  const say = (key, params = {}) => {
    const s = t(key).replace(/\{(\w+)\}/g, (m, k) => (k === 'prods' ? t(`ins.term.${word}`) : k === 'prod' ? t(`ins.term1.${word}`) : params[k] ? F.fmt(params[k].v, params[k].f) : m))
      .replace(/([^.])\.\.$/, '$1.') // «5 p. m.» al final de la frase ya trae su punto
    return s.charAt(0).toUpperCase() + s.slice(1)
  }
  const card = (id, extra) => {
    const a = findAnalysis(id)
    return a && <AnalysisCard key={id} {...{ a, ctx, F, say, onGoTo, extra }} onFilter={set} pinned={items.includes(id)} onPin={() => toggle(id)} />
  }

  const chips = ['product', 'dow', 'hour'].filter((k) => filters[k] !== undefined).map((k) => [k, F.label(k, filters[k], true)])
  const scope = [filters.device && F.label('device', filters.device), filters.cat !== undefined && F.label('category', filters.cat), ...chips.map((c) => c[1])].filter(Boolean)
  const shown = all ? found : found.slice(0, 4)

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 space-y-3">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold text-gray-900 dark:text-white">{t('ins.title')}</h1>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{t('ins.subtitle')}</p>
          </div>
          <button onClick={() => load(true)} className={`${linkClass} px-2 py-1 whitespace-nowrap`}>↻ {t('ins.refresh')}</button>
        </div>
        {data && (
          <div className="flex flex-wrap items-center gap-2">
            {PERIODS.map((d) => <Pill key={d} on={filters.days === d} onClick={() => set({ days: d })}>{t(`ins.p.${d}`)}</Pill>)}
            {data.devices.length > 1 && (
              <select aria-label={t('cajas.title')} value={filters.device ?? ''} onChange={(e) => set({ device: e.target.value || undefined })} className={selectClass}>
                <option value="">{t('ins.allDevices')}</option>
                {data.devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            )}
            {data.cats.size > 0 && (
              <select aria-label={t('ins.by.category')} value={filters.cat ?? ''} onChange={(e) => set({ cat: e.target.value || undefined })} className={selectClass}>
                <option value="">{t('ins.allCats')}</option>
                {[...data.cats].sort((a, b) => a[1].localeCompare(b[1])).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
              </select>
            )}
            {filters.cat === '' && <Chip name={t('ins.noCat')} label={t('ins.removeFilter')} onClick={() => set({ cat: undefined })} />}
            {chips.map(([k, name]) => <Chip key={k} name={name} label={t('ins.removeFilter')} onClick={() => set({ [k]: undefined })} />)}
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-6 bg-gray-50 dark:bg-gray-900">
        {error && <p className="text-sm text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg px-4 py-2">{t('ins.loadError')}</p>}
        {raw?.source === 'offline' && <p className="text-sm text-yellow-900 dark:text-yellow-100 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-300 dark:border-yellow-700 rounded-lg px-4 py-2">{t('ins.offline')}</p>}
        {!data && !error && <p className="text-sm text-gray-500 dark:text-gray-400 text-center py-16">{t('ins.loading')}</p>}
        {data?.sales.length === 0 && <EmptyState icon="💡" message={t('ins.empty')} />}

        {data?.sales.length > 0 && (
          <>
            <Totals ctx={ctx} F={F} />

            <section aria-labelledby="ins-found">
              <h2 id="ins-found" className="text-sm font-semibold text-gray-900 dark:text-white mb-3">{[t('ins.found'), ...scope].join(' · ')}</h2>
              {found.length === 0 && <p className="text-sm text-gray-500 dark:text-gray-400">{t('ins.noneFound')}</p>}
              <ul className="grid grid-cols-1 xl:grid-cols-2 gap-3 items-start">
                {shown.map((i) => {
                  const a = findAnalysis(i.analysis), isOpen = open === i.id
                  return (
                    <li key={i.id} className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-4 min-w-0">
                      <div className="flex gap-3">
                        <span className="text-xl leading-6" aria-hidden="true">{ICON[i.id] ?? a.icon}</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-gray-900 dark:text-white leading-snug">{say(`ins.f.${i.id}`, i.params)}</p>
                          <button onClick={() => setOpen(isOpen ? null : i.id)} aria-expanded={isOpen} className={`${linkClass} mt-1.5`}>{t(isOpen ? 'ins.hideWhy' : 'ins.why')}</button>
                        </div>
                      </div>
                      {isOpen && (
                        <div className="mt-3 space-y-3">
                          <p className="text-xs text-gray-600 dark:text-gray-300 leading-relaxed">{say(`ins.w.${i.id}`, i.params)}</p>
                          {!a.needs(ctx) && <Chart c={a.build(ctx)} {...F} onFilter={set} />}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
              {found.length > 4 && <button onClick={() => setAll(!all)} className={`${linkClass} mt-3`}>{all ? t('ins.less') : `${t('ins.more')} (${found.length - 4})`}</button>}
            </section>

            <div className="flex gap-1 border-b border-gray-200 dark:border-gray-700" role="tablist">
              {['panel', 'gallery', 'build'].map((k) => (
                <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                  className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px ${tab === k ? 'border-primary text-gray-900 dark:text-white' : 'border-transparent text-gray-500 dark:text-gray-400'}`}>{t(`ins.tab.${k}`)}</button>
              ))}
            </div>

            {tab === 'panel' && (items.length === 0
              ? <EmptyState icon="📌" message={t('ins.panelEmpty')} />
              : <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
                  {items.map((id, n) => card(id, <>
                    <IconButton label={t('ins.up')} disabled={n === 0} onClick={() => move(n, -1)}>↑</IconButton>
                    <IconButton label={t('ins.down')} disabled={n === items.length - 1} onClick={() => move(n, 1)}>↓</IconButton>
                  </>))}
                </div>)}

            {tab === 'gallery' && GROUPS.map((g) => (
              <section key={g}>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400 mb-3">{say(`ins.g.${g}`)}</h3>
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">{ANALYSES.filter((a) => a.group === g).map((a) => card(a.id))}</div>
              </section>
            ))}

            {tab === 'build' && (
              <section className="space-y-4">
                <div className="flex flex-wrap gap-4">
                  <Pick label={t('ins.b.measure')} value={build.measure} options={BUILDER.measures.map((m) => [m, t(`ins.m.${m}`)])}
                    onChange={(measure) => setBuild((b) => ({ ...b, measure, ...(!BUILDER.allowed(measure, b.by) && { by: 'day', chart: 'line' }) }))} />
                  <Pick label={t('ins.b.by')} value={build.by} options={BUILDER.by.filter((b) => BUILDER.allowed(build.measure, b)).map((b) => [b, say(`ins.by.${b}`)])}
                    onChange={(by) => setBuild((b) => ({ ...b, by, chart: BUILDER.charts(by).includes(b.chart) ? b.chart : BUILDER.charts(by)[0] }))} />
                  <Pick label={t('ins.b.chart')} value={build.chart} options={BUILDER.charts(build.by).map((c) => [c, t(`ins.c.${c}`)])} onChange={(chart) => setBuild((b) => ({ ...b, chart }))} />
                </div>
                {card(customId(build.measure, build.by, build.chart))}
              </section>
            )}
          </>
        )}
      </div>
    </div>
  )
}

const Chip = ({ name, label, onClick }) => (
  <button type="button" onClick={onClick} aria-label={`${label}: ${name}`} className="inline-flex items-center gap-1.5 text-xs font-medium rounded-full bg-primary/15 text-emerald-800 dark:text-emerald-200 px-3 py-1.5">{name} <span aria-hidden="true">×</span></button>
)

function Totals({ ctx, F }) {
  const { t } = useT()
  const a = ctx.by('all').get('all'), b = ctx.prev && ctx.byPrev('all').get('all')
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      {['revenue', 'count', 'ticket', 'profit'].map((m) => {
        const now = a ? MEASURES[m](a) : 0, before = b ? MEASURES[m](b) : null
        const d = now !== null && before > 0 ? Math.round((now / before - 1) * 100) / 100 : null
        const partial = m === 'profit' && now !== null && a?.costed < a?.revenue * 0.99
        return (
          <div key={m} className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 p-4 min-w-0">
            <p className="text-xs text-gray-500 dark:text-gray-400">{t(`ins.m.${m}`)}{partial ? ` (${t('ins.partial')})` : ''}</p>
            <p className="text-xl font-semibold text-gray-900 dark:text-white mt-1 truncate">{now === null ? '—' : F.fmt(now, UNITS[m])}</p>
            <p className="text-xs mt-0.5 text-gray-500 dark:text-gray-400">
              {now === null ? t('ins.addCosts') : d === null ? t('ins.noPrev') : <><span className={d > 0 ? 'text-emerald-700 dark:text-emerald-300' : d < 0 ? 'text-red-700 dark:text-red-300' : ''}>{d > 0 ? '▲' : d < 0 ? '▼' : '='} {F.fmt(Math.abs(d), 'pct')}</span> {t('ins.vsPrev')}</>}
            </p>
          </div>
        )
      })}
    </div>
  )
}

function AnalysisCard({ a, ctx, F, onFilter, say, onGoTo, pinned, onPin, extra }) {
  const { t } = useT()
  const [asTable, setAsTable] = useState(false)
  const need = a.needs(ctx)
  const c = useMemo(() => (need ? null : a.build(ctx)), [a.id, ctx]) // eslint-disable-line react-hooks/exhaustive-deps
  const title = a.custom ? `${t(`ins.m.${a.custom.measure}`)} · ${say(`ins.by.${a.custom.by}`)}` : say(`ins.a.${a.id}`)
  return (
    <section className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 min-w-0">
      <div className="px-4 pt-3 flex items-center gap-1.5">
        <span aria-hidden="true">{a.icon}</span>
        <h3 className="flex-1 text-sm font-semibold text-gray-900 dark:text-white min-w-0 truncate" title={title}>{title}</h3>
        {extra}
        {c && c.type !== 'table' && <IconButton label={t(asTable ? 'ins.seeChart' : 'ins.seeTable')} onClick={() => setAsTable(!asTable)}>{asTable ? '◔' : '▤'}</IconButton>}
        <button type="button" onClick={onPin} className={`text-xs font-medium rounded-md px-2 py-1 whitespace-nowrap hover:bg-gray-100 dark:hover:bg-gray-700 ${pinned ? 'text-gray-500 dark:text-gray-400' : 'text-primary-dark dark:text-primary'}`}>{t(pinned ? 'ins.unpin' : 'ins.pin')}</button>
      </div>
      <div className="p-4">
        {need ? (
          <div className="text-sm text-gray-500 dark:text-gray-400 py-3">
            <p>🔒 {say(`ins.need.${need.key}`, { have: par(need.have ?? 0, 'count'), need: par(need.need ?? 0, 'count'), left: par(Math.max(0, (need.need ?? 0) - (need.have ?? 0)), 'count') })}</p>
            {(need.key === 'cost' || need.key === 'cats') && <button onClick={() => onGoTo('products')} className={`${linkClass} mt-2`}>{t('ins.goProducts')} →</button>}
          </div>
        ) : (
          <>
            <Chart c={c} {...F} onFilter={onFilter} asTable={asTable} />
            <Note c={c} id={a.id} say={say} />
          </>
        )}
      </div>
    </section>
  )
}

function Note({ c, id, say }) {
  let text = ''
  if (c.forecast) text = say('ins.n.forecast', { low: par(c.forecast.low, 'about'), high: par(c.forecast.high, 'about'), mae: par(c.forecast.mae, 'about'), model: par(c.forecast.model, 'model') })
  else if (c.note?.key === 'pareto') text = say('ins.n.pareto', { n: par(c.note.n, 'count'), of: par(c.note.of, 'count'), pct: par(c.note.share, 'pct') })
  else if (c.coverage !== undefined) text = [c.coverage < 0.99 && say('ins.n.coverage', { pct: par(c.coverage, 'pct') }), c.estimated && say('ins.n.estimated')].filter(Boolean).join(' ')
  else if (['demand', 'pairs', 'weekday'].includes(id)) text = say(`ins.n.${id}`)
  return text ? <p className="text-xs text-gray-500 dark:text-gray-400 mt-3 leading-relaxed">{text}</p> : null
}
