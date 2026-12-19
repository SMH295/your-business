// Lista única de análisis: qué necesita cada uno y cómo se calcula. La galería, el panel y los hallazgos salen de aquí.
import { localDateStr } from '../dates.js'
import { addDays, aggregate, dailySeries, filterWhat, MEASURES, UNITS } from './prepare.js'
import { forecast } from './forecast.js'
import { anomalies, pairs, movers, stopped, pareto, byWeekday } from './patterns.js'

export const PERIODS = [7, 28, 91, 364] // múltiplos de 7: el período anterior tiene los mismos días de la semana

export function context(data, filters, now = new Date()) {
  const { days = 28, dow, hour, ...what } = filters
  const today = localDateStr(now)
  const all = filterWhat(data.sales, what)
  const slot = (s) => (dow === undefined || s.dow === dow) && (hour === undefined || s.hour === hour)
  const from = addDays(today, 1 - days), prevFrom = addDays(from, -days)
  // Hoy va a medias, así que el período anterior se corta a la misma hora de su último día.
  const cut = new Date(now); cut.setDate(cut.getDate() - days)
  const cur = all.filter((s) => s.day >= from && s.day <= today && slot(s))
  const first = data.sales[0]?.day
  const prev = first && first <= prevFrom ? all.filter((s) => s.day >= prevFrom && s.t <= cut.getTime() && slot(s)) : null
  const memo = new Map()
  const once = (k, f) => { if (!memo.has(k)) memo.set(k, f()); return memo.get(k) }
  const yesterday = addDays(today, -1)
  const start = first && first > from ? first : from
  return {
    data, filters, today, from, start, all, cur, prev, once,
    by: (k) => once('c' + k, () => aggregate(cur, k)),
    byPrev: (k) => once('p' + k, () => aggregate(prev ?? [], k)),
    // Historia completa en días cerrados (hoy todavía no termina). Empieza en la primera venta del negocio.
    history: () => once('h', () => (first && first <= yesterday ? dailySeries(all, first, yesterday) : [])),
    halfYear: () => once('h6', () => (first && first <= yesterday ? dailySeries(all, first, yesterday).slice(-182) : [])),
    forecast: (h) => once('f' + h, () => forecast(once('h', () => (first && first <= yesterday ? dailySeries(all, first, yesterday) : [])), h)),
  }
}

// ── Etiquetas: las filas llevan { key, kind } y la pantalla las traduce. ──
const FILTER = { product: 'product', category: 'cat', device: 'device', dow: 'dow', hour: 'hour' }
const row = (by, key, value, extra) => ({ key, kind: by, value, ...(FILTER[by] && { filter: { [FILTER[by]]: key } }), ...extra })
const ORDER = { dow: [1, 2, 3, 4, 5, 6, 0] }
const TOP = 12

function rows(ctx, by, measure) {
  const f = MEASURES[measure], m = ctx.by(by), p = ctx.prev ? ctx.byPrev(by) : null
  if (by === 'dow' || by === 'hour') {
    const hours = [...m.keys()], keys = by === 'dow' ? ORDER.dow : Array.from({ length: Math.max(...hours) - Math.min(...hours) + 1 }, (_, i) => i + Math.min(...hours))
    return keys.map((k) => row(by, k, m.has(k) ? f(m.get(k)) : 0))
  }
  const list = [...m].map(([k, a]) => row(by, k, f(a), p && measure !== 'margin' && { prev: p.has(k) ? f(p.get(k)) : 0 })).filter((r) => r.value !== null)
  return ['day', 'week', 'month'].includes(by) ? list.sort((a, b) => (a.key < b.key ? -1 : 1)) : list.sort((a, b) => b.value - a.value).slice(0, TOP)
}

function line(ctx, by, measure) {
  const f = MEASURES[measure], m = ctx.by(by)
  let keys = []
  if (by === 'day') for (let d = ctx.start; d <= ctx.today; d = addDays(d, 1)) keys.push(d)
  else keys = [...m.keys()].sort()
  const zero = measure === 'ticket' || measure === 'margin' ? null : 0
  const points = keys.map((x) => ({ x, y: m.has(x) ? f(m.get(x)) : zero }))
  return { type: 'line', unit: UNITS[measure], by, points }
}

const needSales = (ctx) => (ctx.cur.length ? null : { key: 'sales' })
const needCost = (ctx) => needSales(ctx) ?? (MEASURES.profit(ctx.by('all').get('all')) === null ? { key: 'cost' } : null)
const needDevices = (ctx) => needSales(ctx) ?? (ctx.data.devices.length > 1 ? null : { key: 'devices' })
const needCats = (ctx) => needSales(ctx) ?? ([...ctx.by('category').keys()].some(Boolean) ? null : { key: 'cats' })
const needPrev = (ctx) => needSales(ctx) ?? (ctx.prev?.length ? null : { key: 'prev' })
const lack = (key, r) => (r.ok ? null : { key, have: r.have, need: r.need })
const bars = (by, measure) => (ctx) => ({ type: 'bars', unit: UNITS[measure], rows: rows(ctx, by, measure) })
const coverage = (ctx) => { const a = ctx.by('all').get('all'); return { coverage: a.revenue ? Math.min(1, a.costed / a.revenue) : 0, estimated: a.estimated > 0 } }

export const ANALYSES = [
  {
    id: 'salesTime', group: 'sales', icon: '📈', needs: needSales,
    build: (ctx) => {
      const c = line(ctx, ctx.filters.days > 100 ? 'week' : 'day', 'revenue')
      if (c.by === 'day' && ctx.prev) {
        const p = ctx.byPrev('day')
        c.prev = c.points.map(({ x }) => ({ x, y: p.get(addDays(x, -ctx.filters.days))?.revenue ?? 0 }))
      }
      return c
    },
  },
  {
    id: 'heat', group: 'sales', icon: '🕒', needs: needSales,
    build: (ctx) => {
      const m = new Map()
      for (const s of ctx.cur) m.set(s.dow * 24 + s.hour, (m.get(s.dow * 24 + s.hour) ?? 0) + s.amount)
      const hs = ctx.cur.map((s) => s.hour)
      const h0 = hs.reduce((a, b) => Math.min(a, b), 23), h1 = hs.reduce((a, b) => Math.max(a, b), 0)
      return { type: 'heat', unit: 'money', hours: Array.from({ length: h1 - h0 + 1 }, (_, i) => h0 + i), rows: ORDER.dow.map((d) => ({ dow: d, cells: Array.from({ length: h1 - h0 + 1 }, (_, i) => m.get(d * 24 + h0 + i) ?? 0) })) }
    },
  },
  {
    id: 'weekday', group: 'sales', icon: '📅', needs: (ctx) => (ctx.halfYear().some((d) => d.value > 0) ? null : { key: 'sales' }),
    build: (ctx) => {
      const all = byWeekday(ctx.halfYear())
      return { type: 'bars', unit: 'money', rows: ORDER.dow.map((d) => row('dow', d, all[d].length ? all[d].reduce((a, b) => a + b, 0) / all[d].length : 0)) }
    },
  },
  { id: 'hours', group: 'sales', icon: '⏰', needs: needSales, build: bars('hour', 'count') },
  { id: 'ticket', group: 'sales', icon: '🧾', needs: needSales, build: (ctx) => line(ctx, ctx.filters.days > 100 ? 'month' : 'day', 'ticket') },
  { id: 'devices', group: 'sales', icon: '🏪', needs: needDevices, build: bars('device', 'revenue') },
  { id: 'topProducts', group: 'products', icon: '⭐', needs: needSales, build: bars('product', 'revenue') },
  { id: 'topUnits', group: 'products', icon: '📦', needs: needSales, build: bars('product', 'units') },
  { id: 'categories', group: 'products', icon: '🏷️', needs: needCats, build: bars('category', 'revenue') },
  {
    id: 'movers', group: 'products', icon: '🔀', needs: needPrev,
    build: (ctx) => ({ type: 'change', rows: movers(ctx.by('product'), ctx.byPrev('product')).slice(0, 10).map((r) => row('product', r.key, r.now - r.before, { now: r.now, before: r.before })) }),
  },
  {
    id: 'pareto', group: 'products', icon: '🎯', needs: needSales,
    build: (ctx) => {
      const p = pareto(ctx.by('product')), sum = [...ctx.by('product').values()].reduce((a, b) => a + b.revenue, 0)
      let acc = 0
      return { type: 'bars', unit: 'pct', note: { key: 'pareto', ...p }, rows: [...ctx.by('product')].sort((a, b) => b[1].revenue - a[1].revenue).slice(0, Math.min(TOP, p.n)).map(([k, a]) => { acc += a.revenue; return row('product', k, a.revenue / sum, { acc: acc / sum }) }) }
    },
  },
  {
    id: 'stopped', group: 'products', icon: '💤', needs: (ctx) => (ctx.all.length ? null : { key: 'sales' }),
    build: (ctx) => ({ type: 'table', cols: ['product', 'lastSale', 'idleDays'], rows: ctx.once('stopped', () => stopped(ctx.all, ctx.data.catalog, ctx.today)).slice(0, 20).map((r) => ({ key: r.key, cells: [{ v: r.key, f: 'product' }, { v: r.last, f: 'day' }, { v: r.idle, f: 'count' }] })) }),
  },
  { id: 'profitProduct', group: 'profit', icon: '💰', needs: needCost, build: (ctx) => ({ ...bars('product', 'profit')(ctx), ...coverage(ctx) }) },
  { id: 'profitCategory', group: 'profit', icon: '🧮', needs: (ctx) => needCost(ctx) ?? needCats(ctx), build: (ctx) => ({ ...bars('category', 'profit')(ctx), ...coverage(ctx) }) },
  { id: 'marginProduct', group: 'profit', icon: '📐', needs: needCost, build: (ctx) => ({ ...bars('product', 'margin')(ctx), ...coverage(ctx) }) },
  {
    id: 'popularity', group: 'profit', icon: '🔎', needs: needCost,
    build: (ctx) => ({
      type: 'scatter', xUnit: 'count', yUnit: 'pct', ...coverage(ctx),
      points: [...ctx.by('product')].filter(([, a]) => a.costed).sort((a, b) => b[1].revenue - a[1].revenue).slice(0, 40).map(([k, a]) => ({ key: k, kind: 'product', x: a.units, y: MEASURES.margin(a), filter: { product: k } })),
    }),
  },
  ...[7, 30].map((h) => ({
    id: 'forecast' + h, group: 'future', icon: '🔮', needs: (ctx) => lack('forecast', ctx.forecast(h)),
    build: (ctx) => {
      const f = ctx.forecast(h)
      return { type: 'line', unit: 'money', by: 'day', points: ctx.history().slice(-28).map((p) => ({ x: p.day, y: p.value })), future: f.points.map((p) => ({ x: p.day, y: p.value, low: p.low, high: p.high })), forecast: f }
    },
  })),
  {
    id: 'demand', group: 'future', icon: '🛍️', needs: (ctx) => lack('forecast', ctx.forecast(7)),
    build: (ctx) => ({ type: 'table', cols: ['product', 'expected', 'range'], note: { key: 'demand' }, rows: demand(ctx).map((r) => ({ key: r.key, cells: [{ v: r.key, f: 'product' }, { v: Math.round(r.total), f: 'count' }, { v: [Math.floor(r.low), Math.ceil(r.high)], f: 'range' }] })) }),
  },
  {
    id: 'anomalies', group: 'future', icon: '⚡', needs: (ctx) => lack('anomalies', ctx.once('anom', () => anomalies(ctx.history()))),
    build: (ctx) => ({ type: 'table', cols: ['day', 'sold', 'usual'], rows: ctx.once('anom').days.slice(0, 15).map((d) => ({ key: d.day, cells: [{ v: d.day, f: 'dayLong' }, { v: d.value, f: 'money' }, { v: d.usual, f: 'money' }] })) }),
  },
  {
    id: 'pairs', group: 'future', icon: '🔗', needs: (ctx) => lack('pairs', basket(ctx)),
    build: (ctx) => ({ type: 'table', cols: ['buys', 'alsoBuys', 'times', 'together'], rows: basket(ctx).pairs.slice(0, 12).map((p) => ({ key: p.a + p.b, cells: [{ v: p.a, f: 'product' }, { v: p.b, f: 'product' }, { v: p.confidence, f: 'pct' }, { v: p.count, f: 'count' }] })) }),
  },
]

// Las parejas se buscan en ventas completas del último año: filtrar por producto o categoría las partiría.
export const basket = (ctx) => ctx.once('pairs', () => {
  const since = addDays(ctx.today, -364), { device } = ctx.filters
  return pairs(ctx.data.sales.filter((s) => s.day >= since && (!device || s.device === device)))
})

// Unidades que se venderían la próxima semana, de los productos que más se venden.
export const demand = (ctx) => ctx.once('demand', () => {
  const h = ctx.history()
  if (!h.length) return []
  const since = addDays(ctx.today, -56)
  const top = [...aggregate(ctx.all.filter((s) => s.day >= since), 'product')].filter(([k]) => ctx.data.catalog.has(k)).sort((a, b) => b[1].units - a[1].units).slice(0, 12)
  return top.map(([key]) => {
    const own = ctx.all.filter((s) => s.items.some((i) => i.key === key))
    const f = forecast(dailySeries(own, own[0].day, h.at(-1).day, (s) => s.items.reduce((a, i) => a + (i.key === key ? i.qty : 0), 0)), 7)
    return f.ok ? { key, total: f.total, low: f.low, high: f.high } : null
  }).filter(Boolean)
})

// ── Creador de gráficos: solo combinaciones que significan algo. ──
export const BUILDER = {
  measures: ['revenue', 'count', 'units', 'ticket', 'profit', 'margin'],
  by: ['day', 'week', 'month', 'dow', 'hour', 'product', 'category', 'device'],
  charts: (by) => (['day', 'week', 'month'].includes(by) ? ['line', 'bars'] : ['bars']),
  // "Valor promedio por venta" de un producto suelto no dice nada útil.
  allowed: (measure, by) => !(measure === 'ticket' && (by === 'product' || by === 'category')),
}
export const customId = (measure, by, chart) => `x:${measure}:${by}:${chart}`
function custom(id) {
  const [, measure, by, chart] = id.split(':')
  if (!BUILDER.measures.includes(measure) || !BUILDER.by.includes(by) || !BUILDER.allowed(measure, by) || !BUILDER.charts(by).includes(chart)) return null
  const money = measure === 'profit' || measure === 'margin'
  return {
    id, custom: { measure, by }, icon: '🎨',
    needs: (ctx) => (money ? needCost(ctx) : null) ?? (by === 'device' ? needDevices(ctx) : by === 'category' ? needCats(ctx) : needSales(ctx)),
    build: (ctx) => ({ ...(chart === 'line' ? line(ctx, by, measure) : bars(by, measure)(ctx)), ...(money && coverage(ctx)) }),
  }
}
export const findAnalysis = (id) => (id.startsWith('x:') ? custom(id) : ANALYSES.find((a) => a.id === id) ?? null)

// ── Tipo de negocio: solo cambia el orden y las palabras, nunca bloquea nada. ──
export const BUSINESS_TYPES = ['comidas', 'tienda', 'ropa', 'belleza', 'farmacia', 'otro']
const PANEL = {
  comidas: ['forecast7', 'heat', 'pairs', 'demand'],
  tienda: ['salesTime', 'demand', 'movers', 'profitProduct'],
  ropa: ['salesTime', 'categories', 'stopped', 'profitCategory'],
  belleza: ['heat', 'topProducts', 'ticket', 'forecast7'],
  farmacia: ['demand', 'movers', 'stopped', 'categories'],
  otro: ['salesTime', 'topProducts', 'weekday', 'forecast7'],
}
export const defaultPanel = (type) => PANEL[type] ?? PANEL.otro
