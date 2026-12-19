// Patrones. Cada uno exige evidencia suficiente: con datos al azar no debe afirmar nada.

export const MIN_ANOMALY_DAYS = 28
export const MIN_BASKETS = 100

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0)
const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }

// Días muy por encima o por debajo de lo normal para ese día de la semana. Los días cerrados no cuentan.
export function anomalies(series) {
  const open = series.filter((p) => p.value > 0)
  if (open.length < MIN_ANOMALY_DAYS) return { ok: false, have: open.length, need: MIN_ANOMALY_DAYS }
  const groups = new Map()
  for (const p of open) { const d = new Date(p.day + 'T12:00').getDay(); (groups.get(d) ?? groups.set(d, []).get(d)).push(p) }
  const rel = []
  for (const g of groups.values()) {
    if (g.length < 4) continue
    const usual = median(g.map((p) => p.value))
    for (const p of g) rel.push({ ...p, usual, r: p.value / usual - 1 })
  }
  const mad = Math.max(1.4826 * median(rel.map((p) => Math.abs(p.r))), 0.08)
  const days = rel.filter((p) => Math.abs(p.r) / mad >= 4 && Math.abs(p.r) >= 0.4).map(({ day, value, usual }) => ({ day, value, usual }))
  return { ok: true, days: days.sort((a, b) => (a.day < b.day ? 1 : -1)) }
}

// Día de la semana que se sale del resto: hace falta diferencia grande y consistente.
// Ventas de cada día abierto, agrupadas por día de la semana. Lo usan el hallazgo y su gráfico, para que siempre coincidan.
export function byWeekday(series) {
  const all = Array.from({ length: 7 }, () => [])
  for (const p of series) if (p.value > 0) all[new Date(p.day + 'T12:00').getDay()].push(p.value)
  return all
}

export function bestWeekday(series) {
  const all = byWeekday(series)
  if (all.flat().length < MIN_ANOMALY_DAYS) return null
  let best = null
  all.forEach((v, dow) => {
    if (v.length < 4) return
    const rest = all.flatMap((x, i) => (i === dow ? [] : x))
    if (rest.length < 8) return
    const a = mean(v), b = mean(rest)
    const varOf = (x, m) => x.reduce((s, q) => s + (q - m) ** 2, 0) / Math.max(1, x.length - 1)
    const t = (a - b) / Math.sqrt(varOf(v, a) / v.length + varOf(rest, b) / rest.length || 1e-9)
    if (t > 3.5 && a / b >= 1.15 && (!best || a > best.avg)) best = { dow, avg: a, rest: b, lift: a / b - 1 }
  })
  return best
}

// Qué se vende junto. Lo esperado por azar tiene en cuenta el tamaño de cada compra: en una compra grande
// cualquier par coincide más, y eso no es una relación entre productos.
export function pairs(sales) {
  if (sales.length < MIN_BASKETS) return { ok: false, have: sales.length, need: MIN_BASKETS }
  const inAll = new Map(), inMulti = new Map(), both = new Map()
  let slots = 0, pairSlots = 0
  for (const s of sales) {
    const ks = [...new Set(s.items.map((i) => i.key))].sort()
    for (const k of ks) inAll.set(k, (inAll.get(k) ?? 0) + 1)
    if (ks.length < 2) continue
    slots += ks.length; pairSlots += ks.length * (ks.length - 1)
    ks.forEach((a, i) => {
      inMulti.set(a, (inMulti.get(a) ?? 0) + 1)
      for (let j = i + 1; j < ks.length; j++) { const id = a + '\u0000' + ks[j]; both.set(id, (both.get(id) ?? 0) + 1) }
    })
  }
  let sq = 0
  for (const n of inMulti.values()) sq += (n / slots) ** 2
  const list = []
  for (const [id, n] of both) {
    if (n < 5) continue
    let [a, b] = id.split('\u0000')
    const expected = ((inMulti.get(a) / slots) * (inMulti.get(b) / slots) * pairSlots) / Math.max(1 - sq, 0.05)
    const lift = n / expected
    if (lift < 1.2 || (n - expected) / Math.sqrt(expected) < 4) continue
    if (inAll.get(a) > inAll.get(b)) [a, b] = [b, a] // de A (menos común) hacia B: la frase más útil
    list.push({ a, b, count: n, confidence: n / inAll.get(a), lift })
  }
  return { ok: true, pairs: list.filter((p) => p.confidence >= 0.2).sort((x, y) => y.count * Math.log(y.lift) - x.count * Math.log(x.lift)) }
}

// Productos que suben o bajan frente al período anterior (en número de ventas, no en dinero: no depende del precio).
export function movers(cur, prev) {
  const out = []
  for (const key of new Set([...cur.keys(), ...prev.keys()])) {
    const a = cur.get(key)?.count ?? 0, b = prev.get(key)?.count ?? 0
    if (a + b < 10) continue
    const change = b ? a / b - 1 : null
    out.push({ key, now: a, before: b, change, solid: Math.abs(a - b) / Math.sqrt(a + b) >= 3 && (change === null || Math.abs(change) >= 0.25) })
  }
  return out.sort((x, y) => Math.abs(y.now - y.before) - Math.abs(x.now - x.before))
}

// Siguen en el catálogo, se vendían seguido y llevan mucho más tiempo quietos que de costumbre.
export function stopped(sales, catalog, today) {
  const days = new Map()
  for (const s of sales) for (const i of s.items) { const a = days.get(i.key) ?? days.set(i.key, []).get(i.key); if (a.at(-1) !== s.day) a.push(s.day) }
  const diff = (a, b) => Math.round((new Date(b + 'T12:00') - new Date(a + 'T12:00')) / 864e5)
  const out = []
  for (const [key, d] of days) {
    if (d.length < 6 || !catalog.has(key)) continue
    const gaps = d.slice(1).map((x, i) => diff(d[i], x))
    const idle = diff(d.at(-1), today)
    if (idle >= Math.max(14, 5 * median(gaps))) out.push({ key, idle, last: d.at(-1) })
  }
  return out.sort((a, b) => a.idle - b.idle)
}

// Cuántos productos hacen el 80% del ingreso.
export function pareto(byProduct) {
  const rows = [...byProduct].sort((a, b) => b[1].revenue - a[1].revenue)
  const sum = rows.reduce((s, r) => s + r[1].revenue, 0)
  let acc = 0, n = 0
  while (n < rows.length && acc < sum * 0.8) acc += rows[n++][1].revenue
  return { n, of: rows.length, share: sum ? acc / sum : 0 }
}

// Ventana de 3 horas seguidas con más ventas.
export function peakHours(byHour) {
  const c = Array.from({ length: 24 }, (_, h) => byHour.get(h)?.count ?? 0)
  const sum = c.reduce((a, b) => a + b, 0)
  let best = { from: 0, n: -1 }
  for (let h = 0; h <= 21; h++) { const n = c[h] + c[h + 1] + c[h + 2]; if (n > best.n) best = { from: h, n } }
  return { from: best.from, to: best.from + 3, share: sum ? best.n / sum : 0, total: sum }
}

