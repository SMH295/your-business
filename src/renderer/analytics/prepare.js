// Convierte las ventas guardadas en datos listos para analizar. Sin dependencias: lo usan la app y la demo.
import { parseDbTime, localDateStr } from '../dates.js'

export const norm = (s) => String(s ?? '').trim().toLowerCase()
export const dayDate = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d) }
export const addDays = (day, n) => { const d = dayDate(day); d.setDate(d.getDate() + n); return localDateStr(d) }
const pos = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0)
const cost = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : null)

export function prepare({ sales = [], products = [], devices = [] }) {
  // Se busca por nombre y no por id: al pasar a Negocios el catálogo recibe ids nuevos en la nube.
  const byName = new Map(products.map((p) => [norm(p.nombre), p]))
  const names = new Map(products.map((p) => [norm(p.nombre), p.nombre]))
  const out = []
  for (const v of sales) {
    const t = parseDbTime(v.fecha_hora)
    if (Number.isNaN(t.getTime())) continue
    let raw
    try { raw = JSON.parse(v.detalle) } catch { raw = [] }
    const items = []
    for (const it of Array.isArray(raw) ? raw : []) {
      const key = norm(it?.nombre), qty = pos(it?.cantidad)
      if (!key || !qty) continue
      if (!names.has(key)) names.set(key, String(it.nombre).trim())
      const p = byName.get(key)
      const own = cost(it.costo), unit = own ?? cost(p?.costo)
      items.push({
        key, qty, revenue: pos(it.subtotal) || qty * pos(it.precio),
        cat: String(p?.categoria || it.categoria || '').trim(),
        cost: unit === null ? null : unit * qty,
        estimated: own === null && unit !== null,
      })
    }
    out.push({ t: t.getTime(), day: localDateStr(t), dow: t.getDay(), hour: t.getHours(), device: v.device_id ?? '', amount: pos(v.total), items })
  }
  out.sort((a, b) => a.t - b.t)
  const cats = new Map()
  for (const p of products) if (p.categoria?.trim()) cats.set(norm(p.categoria), p.categoria.trim())
  for (const s of out) for (const i of s.items) if (i.cat && !cats.has(norm(i.cat))) cats.set(norm(i.cat), i.cat)
  for (const s of out) for (const i of s.items) i.cat = norm(i.cat)
  return { sales: out, names, cats, devices, catalog: new Set(byName.keys()) }
}

// Filtros de "qué" (caja, categoría, producto). Al filtrar por producto, el valor de la venta es solo el de esos productos.
export function filterWhat(sales, { device, cat, product } = {}) {
  let r = device ? sales.filter((s) => s.device === device) : sales
  if (cat === undefined && !product) return r
  const out = []
  for (const s of r) {
    const items = s.items.filter((i) => (cat === undefined || i.cat === cat) && (!product || i.key === product))
    if (items.length) out.push({ ...s, items, amount: items.reduce((a, i) => a + i.revenue, 0) })
  }
  return out
}

const empty = () => ({ revenue: 0, count: 0, units: 0, cost: 0, costed: 0, estimated: 0 })
function addItem(a, i) {
  a.units += i.qty
  if (i.cost !== null) { a.cost += i.cost; a.costed += i.revenue; if (i.estimated) a.estimated += i.revenue }
}

export const KEYS = {
  day: (s) => s.day,
  week: (s) => addDays(s.day, -((s.dow + 6) % 7)), // lunes de esa semana
  month: (s) => s.day.slice(0, 7),
  dow: (s) => s.dow,
  hour: (s) => s.hour,
  device: (s) => s.device,
  all: () => 'all',
}

export function aggregate(sales, by) {
  const m = new Map()
  const at = (k) => { let a = m.get(k); if (!a) m.set(k, (a = empty())); return a }
  if (by === 'product' || by === 'category') {
    for (const s of sales) {
      const seen = new Set()
      for (const i of s.items) {
        const k = by === 'product' ? i.key : i.cat
        const a = at(k)
        a.revenue += i.revenue
        if (!seen.has(k)) { a.count++; seen.add(k) }
        addItem(a, i)
      }
    }
  } else {
    const key = KEYS[by]
    for (const s of sales) {
      const a = at(key(s))
      a.revenue += s.amount; a.count++
      for (const i of s.items) addItem(a, i)
    }
  }
  return m
}

export const total = (sales) => aggregate(sales, 'all').get('all') ?? empty()

// null = no se puede calcular (por ejemplo, ganancia sin ningún costo).
export const MEASURES = {
  revenue: (a) => a.revenue,
  count: (a) => a.count,
  units: (a) => a.units,
  ticket: (a) => (a.count ? a.revenue / a.count : null),
  profit: (a) => (a.costed ? a.costed - a.cost : null),
  margin: (a) => (a.costed ? (a.costed - a.cost) / a.costed : null),
}
export const UNITS = { revenue: 'money', count: 'count', units: 'count', ticket: 'money', profit: 'money', margin: 'pct' }

// Serie diaria sin huecos entre dos días. Los días sin ventas valen 0; antes de la primera venta no hay serie.
export function dailySeries(sales, from, to, value = (s) => s.amount) {
  const m = new Map()
  for (const s of sales) m.set(s.day, (m.get(s.day) ?? 0) + value(s))
  const out = []
  for (let d = from; d <= to; d = addDays(d, 1)) out.push({ day: d, value: m.get(d) ?? 0 })
  return out
}
