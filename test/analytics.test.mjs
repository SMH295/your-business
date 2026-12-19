// Pruebas del motor de análisis. Uso: npm test
import test from 'node:test'
import assert from 'node:assert/strict'
import { prepare, aggregate, total, dailySeries, filterWhat, MEASURES, addDays } from '../src/renderer/analytics/prepare.js'
import { forecast } from '../src/renderer/analytics/forecast.js'
import { anomalies, bestWeekday, pairs, movers, stopped, pareto } from '../src/renderer/analytics/patterns.js'

const rng = (seed) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
const START = '2026-01-05' // lunes
const series = (n, f) => Array.from({ length: n }, (_, i) => { const day = addDays(START, i); return { day, value: Math.max(0, f(i, new Date(day + 'T12:00').getDay())) } })
const db = (d) => d.toISOString().replace('T', ' ').slice(0, 19)
const sale = (day, hour, items, extra = {}) => ({ fecha_hora: db(new Date(`${day}T${String(hour).padStart(2, '0')}:15:00`)), total: items.reduce((s, i) => s + i.subtotal, 0), detalle: JSON.stringify(items), ...extra })
const it = (nombre, cantidad = 1, precio = 100, extra = {}) => ({ nombre, cantidad, precio, subtotal: cantidad * precio, ...extra })

test('pronóstico: aprende el patrón semanal y la tendencia', () => {
  const r = rng(5)
  const truth = (i, dow) => 100 + i + (dow === 5 ? 80 : dow === 0 ? -50 : 0)
  const f = forecast(series(120, (i, dow) => truth(i, dow) + (r() - 0.5) * 10), 7)
  assert.ok(f.ok)
  f.points.forEach((p, k) => assert.ok(Math.abs(p.value - truth(120 + k, new Date(p.day + 'T12:00').getDay())) < 25, `${p.day} ${p.value}`))
  assert.equal(f.points[0].day, addDays(START, 120))
})
test('pronóstico: el modelo elegido nunca es peor que el promedio simple', () => {
  for (let k = 1; k <= 30; k++) { const r = rng(k * 991); const f = forecast(series(30 + k * 5, () => 50 + r() * 100), 7); assert.ok(f.mae <= f.baseline) }
})
test('pronóstico: el rango de la semana contiene el resultado real cerca del 80% de las veces', () => {
  let hit = 0
  for (let k = 1; k <= 200; k++) {
    const r = rng(k * 7919), s = series(97, (i, dow) => 200 + (dow === 6 ? 100 : 0) + (r() + r() + r() - 1.5) * 120)
    const f = forecast(s.slice(0, 90), 7), real = s.slice(90).reduce((a, p) => a + p.value, 0)
    if (real >= f.low && real <= f.high) hit++
  }
  assert.ok(hit >= 150 && hit <= 190, `acertó ${hit}/200`)
})
test('pronóstico: negocio nuevo dice cuánto falta; día siempre cerrado queda en cero', () => {
  assert.deepEqual(forecast(series(10, () => 50), 7), { ok: false, have: 10, need: 21 })
  assert.equal(forecast(series(35, () => 50), 30).ok, false)
  const f = forecast(series(84, (i, dow) => (dow === 0 ? 0 : 100)), 14)
  for (const p of f.points) if (new Date(p.day + 'T12:00').getDay() === 0) assert.ok(p.value < 15, `${p.value}`)
})
test('días raros: encuentra el pico y no inventa con datos al azar', () => {
  const s = series(90, (i) => (i === 60 ? 900 : 200 + (i % 7) * 5))
  assert.deepEqual(anomalies(s).days.map((d) => d.day), [addDays(START, 60)])
  let found = 0, weekday = 0
  for (let k = 1; k <= 100; k++) { const r = rng(k * 104729); const x = series(90, () => 200 + (r() + r() + r() - 1.5) * 100); found += anomalies(x).days.length; if (bestWeekday(x)) weekday++ }
  assert.ok(found <= 10, `${found} días raros falsos en 9000`)
  assert.ok(weekday <= 3, `${weekday} falsos en 100`)
})
test('mejor día de la semana', () => {
  const r = rng(3), b = bestWeekday(series(90, (i, d) => (d === 5 ? 160 : 100) + r() * 20))
  assert.equal(b.dow, 5); assert.ok(b.lift > 0.4 && b.lift < 0.7)
})
test('productos juntos: halla la pareja real y ninguna al azar, aun con compras grandes', () => {
  const r = rng(11), list = []
  for (let i = 0; i < 600; i++) {
    const x = []
    if (r() < 0.3) { x.push(it('Hamburguesa')); if (r() < 0.8) x.push(it('Gaseosa')) }
    for (const p of ['Jugo', 'Papas', 'Perro']) if (r() < 0.25) x.push(it(p))
    if (x.length) list.push(sale(addDays(START, i % 60), 12, x))
  }
  const found = pairs(prepare({ sales: list }).sales).pairs
  assert.deepEqual(found.map((p) => [p.a, p.b].sort().join('+')), ['gaseosa+hamburguesa'])
  let fake = 0
  for (let k = 1; k <= 20; k++) {
    const q = rng(k * 613), rnd = []
    for (let i = 0; i < 500; i++) { const n = 1 + Math.floor(q() * q() * 12); rnd.push(sale(addDays(START, i % 60), 12, [...new Set(Array.from({ length: n }, () => 'P' + Math.floor(q() * 20)))].map((p) => it(p)))) }
    fake += pairs(prepare({ sales: rnd }).sales).pairs.length
  }
  assert.ok(fake <= 2, `${fake} parejas falsas`)
})
test('preparar: hora local, detalles dañados, costos y categorías', () => {
  const d = prepare({
    products: [{ id: 1, nombre: 'Café', costo: 40, categoria: 'Bebidas' }, { id: 2, nombre: 'Pan', costo: null, categoria: '' }],
    sales: [
      sale('2026-03-01', 23, [it('café', 2, 100, { id: 2, costo: 30 }), it('Pan')]), // id de otro producto: manda el nombre
      sale('2026-03-02', 0, [it('Café')]),
      { fecha_hora: '2026-03-02 12:00:00', total: 500, detalle: '{roto' },
      { fecha_hora: 'nada', total: 500, detalle: '[]' },
    ],
  })
  assert.deepEqual(d.sales.map((s) => [s.day, s.hour]).slice(0, 2), [['2026-03-01', 23], ['2026-03-02', 0]])
  assert.equal(d.sales.length, 3)
  const t = total(d.sales)
  assert.deepEqual([t.revenue, t.cost, t.costed, t.estimated], [900, 100, 300, 100]) // 2×30 guardado + 1×40 actual
  assert.equal(MEASURES.profit(t), 200)
  assert.equal(MEASURES.profit(aggregate(d.sales, 'product').get('pan')), null)
  assert.equal(aggregate(d.sales, 'category').get('bebidas').units, 3)
  assert.equal(filterWhat(d.sales, { product: 'pan' })[0].amount, 100)
})
test('costo 0 es un costo válido; vacío no', () => {
  const d = prepare({ products: [{ nombre: 'A', costo: 0 }, { nombre: 'B', costo: '' }], sales: [sale('2026-03-01', 10, [it('A'), it('B')])] })
  assert.deepEqual(d.sales[0].items.map((i) => i.cost), [0, null])
})
test('serie diaria sin huecos al cambiar la hora', () => {
  const s = dailySeries([], '2026-03-01', '2026-11-30')
  assert.equal(new Set(s.map((p) => p.day)).size, 275)
})
test('suben, bajan, dejaron de venderse y 80/20', () => {
  const m = movers(new Map([['a', { count: 60 }], ['b', { count: 21 }]]), new Map([['a', { count: 20 }], ['b', { count: 20 }]]))
  assert.deepEqual(m.map((x) => [x.key, x.solid]), [['a', true], ['b', false]])
  const list = Array.from({ length: 40 }, (_, i) => sale(addDays(START, i), 12, i < 12 ? [it('Viejo'), it('Nuevo')] : [it('Nuevo')]))
  const d = prepare({ sales: list, products: [{ nombre: 'Viejo' }, { nombre: 'Nuevo' }] })
  assert.deepEqual(stopped(d.sales, d.catalog, addDays(START, 40)).map((x) => [x.key, x.idle]), [['viejo', 29]])
  assert.equal(pareto(new Map([['a', { revenue: 90 }], ['b', { revenue: 10 }]])).n, 1)
})

// ── Galería y hallazgos ──
import { context, ANALYSES, BUILDER, customId, findAnalysis, demand } from '../src/renderer/analytics/catalog.js'
import { insights } from '../src/renderer/analytics/insights.js'

function shop(days, { seed = 9, perDay = 12, n = 10 } = {}) {
  const r = rng(seed), now = new Date('2026-06-19T15:30:00'), today = '2026-06-19', sales = []
  const products = Array.from({ length: n }, (_, i) => ({ id: i + 1, nombre: `Prod ${i}`, precio: 1000 * (i + 1), costo: i === 2 ? 5000 : 600 * (i + 1), categoria: i % 2 ? 'Uno' : 'Dos' }))
  for (let b = days; b >= 0; b--) {
    const day = addDays(today, -b), dow = new Date(day + 'T12:00').getDay(), k = Math.round(perDay * (dow === 5 ? 2 : 1) * (0.8 + r() * 0.4))
    for (let i = 0; i < k; i++) {
      const h = b === 0 ? 8 + Math.floor(r() * 7) : 8 + Math.floor(r() * 12)
      const chosen = new Set([Math.floor(r() * r() * n)]); if (r() < 0.4) chosen.add(Math.floor(r() * n))
      sales.push(sale(day, h, [...chosen].map((c) => it(products[c].nombre, 1 + Math.floor(r() * 2), products[c].precio)), { device_id: r() < 0.5 ? 'a' : 'b' }))
    }
  }
  return { now, data: prepare({ sales, products, devices: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }), raw: { sales, products } }
}
const finite = (x) => { if (typeof x === 'number') assert.ok(Number.isFinite(x)); else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) if (k !== 'fn') finite(v) }

test('todos los análisis se pueden construir o dicen qué falta, con mucho, poco o nada de historial', () => {
  for (const d of [0, 1, 6, 25, 130]) {
    const { data, now } = shop(d)
    for (const filters of [{ days: 7 }, { days: 28 }, { days: 364 }, { days: 28, cat: 'uno' }, { days: 28, product: 'prod 1', dow: 5 }, { days: 28, hour: 3 }, { days: 7, device: 'a' }]) {
      const ctx = context(data, filters, now)
      const customs = BUILDER.measures.flatMap((m) => BUILDER.by.flatMap((b) => BUILDER.charts(b).map((c) => findAnalysis(customId(m, b, c))))).filter(Boolean)
      for (const a of [...ANALYSES, ...customs]) { const need = a.needs(ctx); if (need) assert.ok(need.key, a.id); else finite(a.build(ctx)) }
      finite(insights(ctx, 'comidas'))
    }
  }
  const none = context(prepare({}), { days: 28 })
  for (const a of ANALYSES) assert.ok(a.needs(none), a.id)
  assert.deepEqual(insights(none), [])
})
test('hallazgos: viernes, producto a pérdida y pronóstico aparecen; los totales cuadran', () => {
  const { data, now } = shop(130), ctx = context(data, { days: 28 }, now), list = insights(ctx, 'tienda')
  const ids = list.map((i) => i.id)
  assert.equal(ids[0], 'loss'); assert.equal(list[0].params.product.v, 'prod 2')
  assert.ok(ids.includes('forecast') && ids.includes('weekday'))
  assert.equal(list.find((i) => i.id === 'weekday').params.dow.v, 5)
  // El gráfico que abre «¿Por qué?» tiene que mostrar el mismo mejor día.
  const chart = findAnalysis('weekday').build(ctx).rows
  assert.equal(chart.reduce((a, b) => (b.value > a.value ? b : a)).key, 5)
  const sum = ctx.cur.reduce((s, x) => s + x.amount, 0)
  const byProduct = [...ctx.by('product').values()].reduce((s, a) => s + a.revenue, 0)
  assert.equal(byProduct, sum)
  assert.ok(demand(ctx).length > 5)
})
test('el período anterior se corta a la misma hora y no se compara si falta historial', () => {
  const { data, now } = shop(130), c = context(data, { days: 7 }, now)
  assert.equal(c.from, '2026-06-13'); assert.ok(c.prev.at(-1).t <= new Date('2026-06-12T15:30:00').getTime())
  assert.equal(c.prev[0].day, '2026-06-06')
  assert.equal(context(shop(10).data, { days: 7 }, now).prev, null)
})
test('velocidad: 50.000 ventas en menos de un segundo', () => {
  const { raw, now } = shop(360, { perDay: 122, n: 200 })
  assert.ok(raw.sales.length > 45000, String(raw.sales.length))
  const t = performance.now(), ctx = context(prepare({ ...raw, devices: [] }), { days: 28 }, now)
  insights(ctx, 'otro')
  const ms = performance.now() - t
  console.log(`   ${raw.sales.length} ventas en ${Math.round(ms)} ms`)
  assert.ok(ms < 1000, `${ms} ms`)
})
