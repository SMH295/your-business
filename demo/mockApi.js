// Fake window.api for the website demo: same shapes the Electron main process returns,
// with sample data kept in memory (nothing is saved, nothing leaves the browser).

const pad = (n) => String(n).padStart(2, '0')
// SQLite CURRENT_TIMESTAMP format (UTC): "YYYY-MM-DD HH:MM:SS"
const sqlUtc = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const parseUtc = (s) => new Date(s.replace(' ', 'T') + 'Z')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

const productos = [
  { id: 1, nombre: 'Hamburguesa clásica', precio: 18000, costo: 8200, categoria: 'Comidas' },
  { id: 2, nombre: 'Hamburguesa doble', precio: 24000, costo: 12500, categoria: 'Comidas' },
  { id: 3, nombre: 'Perro caliente', precio: 12000, costo: 5600, categoria: 'Comidas' },
  { id: 4, nombre: 'Salchipapa', precio: 15000, costo: 6100, categoria: 'Comidas' },
  { id: 5, nombre: 'Papas fritas', precio: 7000, costo: 2300, categoria: 'Acompañantes' },
  { id: 6, nombre: 'Gaseosa 400 ml', precio: 4000, costo: 2200, categoria: 'Bebidas' },
  { id: 7, nombre: 'Jugo natural', precio: 6000, costo: 2600, categoria: 'Bebidas' },
  { id: 8, nombre: 'Combo familiar', precio: 55000, costo: 33000, categoria: 'Combos' },
]
let nextProductId = 9

// Deterministic pseudo-random so the demo looks the same on every visit.
let seed = 7
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)

const ventas = []
const pedidos = []
let nextVentaId = 1
let nextPedidoId = 1

function makeDetalle() {
  const items = []
  const n = 1 + Math.floor(rnd() * 3)
  for (let i = 0; i < n; i++) {
    // Some products sell more, and fries often go with the classic burger, so the demo has patterns to show.
    const p = items[0]?.id === 1 && rnd() < 0.6 ? productos[4] : productos[Math.floor(rnd() ** 1.5 * productos.length)]
    const ex = items.find((x) => x.id === p.id)
    if (ex) { ex.cantidad++; ex.subtotal = ex.cantidad * ex.precio }
    else items.push({ id: p.id, nombre: p.nombre, precio: p.precio, cantidad: 1 + Math.floor(rnd() * 2), subtotal: 0, costo: p.costo, categoria: p.categoria })
  }
  items.forEach((x) => { x.subtotal = x.cantidad * x.precio })
  return items
}

function addVenta(date, numero_orden) {
  const items = makeDetalle()
  const v = { id: nextVentaId++, device_id: rnd() < 0.6 ? 'demo-admin' : 'demo-centro', numero_orden, fecha_hora: sqlUtc(date), total: items.reduce((s, x) => s + x.subtotal, 0), detalle: JSON.stringify(items) }
  ventas.push(v)
  return v
}

// Past 120 days: busier on Fridays and weekends, a few closed days, slowly growing.
const now = new Date()
for (let back = 120; back >= 1; back--) {
  const day = new Date(now); day.setDate(day.getDate() - back)
  const dow = day.getDay()
  if (dow === 1 && rnd() < 0.7) continue
  const count = 5 + Math.floor((120 - back) / 30) + Math.floor(rnd() * 6) + (dow === 5 || dow === 6 ? 6 : 0) + (dow === 0 ? 3 : 0)
  for (let i = 0; i < count; i++) {
    const t = new Date(day); t.setHours(11 + Math.floor((rnd() + rnd()) * 5.5), Math.floor(rnd() * 60), Math.floor(rnd() * 60), 0)
    addVenta(t, i + 1)
  }
}
// Today: a few sales earlier in the day (never in the future).
{
  const start = new Date(now); start.setHours(Math.min(11, now.getHours()), 0, 0, 0)
  const span = Math.max(0, now.getTime() - start.getTime())
  const times = [0.1, 0.3, 0.5, 0.7, 0.9].map((f) => new Date(start.getTime() + span * f))
  times.forEach((t, i) => addVenta(t, i + 1))
}
const today = () => ventas.filter((v) => localDay(parseUtc(v.fecha_hora)) === localDay(new Date())).sort((a, b) => a.numero_orden - b.numero_orden)
// Order board: today's last three sales, the first one already done.
today().slice(-3).forEach((v, i) => {
  pedidos.push({ id: nextPedidoId++, numero_orden: v.numero_orden, total: v.total, detalle: v.detalle, nota: i === 1 ? 'Sin cebolla' : '', hecho: i === 0 ? 1 : 0, creado_en: v.fecha_hora })
})

const notes = {}
const config = { geminiKey: 'demo' }
let negocio = { id: 1, nombre: 'Mi Hamburguesería', tipo: 'comidas' }
let panel = null
const images = {}
let nextImage = 1
const saveImage = (d) => { const id = `img${nextImage++}`; images[id] = d; return id }
let consent = false
const user = { id: 'demo', email: 'demo@yourbusinesspos.com' }
const ents = { tier: 'negocios', plan: 'mensual', valid: true, grace: false, founder: false, expires_at: null }
// Cajas de ejemplo (plan Negocios): esta demo es la caja administradora, hay otra activa y una esperando aprobación.
const devices = [
  { id: 'demo-admin', name: 'Caja principal', status: 'active', is_admin: true, current: true, created_at: Date.now() - 90 * 864e5, last_seen: Date.now() },
  { id: 'demo-centro', name: 'Sucursal Centro', status: 'active', is_admin: false, current: false, created_at: Date.now() - 30 * 864e5, last_seen: Date.now() - 3 * 60e3 },
  { id: 'demo-nueva', name: 'Caja 3', status: 'pending', is_admin: false, current: false, created_at: Date.now() - 5 * 60e3, last_seen: Date.now() - 5 * 60e3 },
]
const centroBoard = [
  { device_id: 'demo-centro', local_id: 1, numero_orden: 14, total: 31000, detalle: JSON.stringify([{ nombre: 'Hamburguesa doble', cantidad: 1, subtotal: 22000 }, { nombre: 'Gaseosa', cantidad: 2, subtotal: 9000 }]), nota: 'Para llevar', hecho: 0, creado_en: sqlUtc(new Date(Date.now() - 6 * 60e3)) },
  { device_id: 'demo-centro', local_id: 2, numero_orden: 15, total: 12000, detalle: JSON.stringify([{ nombre: 'Salchipapa', cantidad: 1, subtotal: 12000 }]), nota: '', hecho: 0, creado_en: sqlUtc(new Date(Date.now() - 2 * 60e3)) },
]

const DEMO_REPLY = 'Esta es una respuesta de ejemplo (en la app real responde la IA con tus datos).\n\n' +
  '• Tu producto estrella es la Hamburguesa clásica: asegúrate de tener pan y carne de sobra el viernes.\n' +
  '• Los viernes y sábados vendes casi el doble: considera un ayudante extra esos días.\n' +
  '• Prueba un combo con Salchipapa + Gaseosa para subir el valor de cada venta.'

export function installMockApi() {
  const ok = async (v) => v
  window.api = {
    auth: {
      register: async () => ({ ok: true, user }),
      login: async () => ({ ok: true, user }),
      restore: async () => ({ ok: true, user }),
      logout: async () => ({ ok: true }),
      changePassword: async () => ({ ok: false, error: 'demo' }),
      changeEmail: async () => ({ ok: false, error: 'demo' }),
      resetRequest: async () => ({ ok: true }),
      resetConfirm: async () => ({ ok: true }),
    },
    negocio: {
      get: async () => ({ ...negocio }),
      create: async (d) => (negocio = { id: 1, ...d }),
      update: async (d) => (negocio = { ...negocio, ...d }),
    },
    productos: {
      getAll: async () => [...productos].sort((a, b) => a.nombre.localeCompare(b.nombre)).map((p) => ({ ...p })),
      create: async ({ imagen, ...d }) => { const p = { id: nextProductId++, ...d, imagen: imagen ? saveImage(imagen) : null }; productos.push(p); return { ...p } },
      update: async ({ id, imagen, ...d }) => { const p = productos.find((x) => x.id === id); Object.assign(p, d, imagen !== undefined && { imagen: imagen ? saveImage(imagen) : null }); return { ...p } },
      image: async (id) => images[id] ?? null,
      delete: async ({ id }) => { productos.splice(productos.findIndex((x) => x.id === id), 1); return { ok: true } },
    },
    ventas: {
      create: async ({ numero_orden, total, detalle }) => { const v = { id: nextVentaId++, device_id: 'demo-admin', numero_orden, fecha_hora: sqlUtc(new Date()), total, detalle }; ventas.push(v); return { ...v } },
      getToday: async () => today().map((v) => ({ ...v })),
      getNextOrder: async () => Math.max(0, ...today().map((v) => v.numero_orden),
        ...pedidos.filter((p) => localDay(parseUtc(p.creado_en)) === localDay(new Date())).map((p) => p.numero_orden || 0)) + 1,
      delete: async ({ id }) => { ventas.splice(ventas.findIndex((x) => x.id === id), 1); return { ok: true } },
    },
    pedidos: {
      getAll: async () => [...pedidos].sort((a, b) => a.hecho - b.hecho || a.creado_en.localeCompare(b.creado_en)).map((p) => ({ ...p })),
      create: async (d) => { const p = { id: nextPedidoId++, numero_orden: d.numero_orden, total: d.total, detalle: d.detalle ?? null, nota: d.nota ?? '', hecho: d.hecho ?? 0, creado_en: sqlUtc(new Date()) }; pedidos.push(p); return { ...p } },
      update: async ({ id, nota, hecho }) => { Object.assign(pedidos.find((x) => x.id === id), { nota, hecho }); return { ok: true } },
      delete: async ({ id }) => { pedidos.splice(pedidos.findIndex((x) => x.id === id), 1); return { ok: true } },
    },
    analytics: {
      getStats: async () => {
        const todayLocal = localDay(new Date())
        const hoy = ventas.filter((v) => localDay(parseUtc(v.fecha_hora)) === todayLocal)
        const ventasHoy = { count: hoy.length, total: hoy.reduce((s, v) => s + v.total, 0) }
        const byHour = {}
        hoy.forEach((v) => { const h = pad(parseUtc(v.fecha_hora).getHours()); (byHour[h] ||= { hora: h, count: 0, total: 0 }); byHour[h].count++; byHour[h].total += v.total })
        const since = new Date(); since.setDate(since.getDate() - 6)
        const byDay = {}
        ventas.filter((v) => parseUtc(v.fecha_hora) >= since).forEach((v) => { const d = localDay(parseUtc(v.fecha_hora)); (byDay[d] ||= { dia: d, count: 0, total: 0 }); byDay[d].count++; byDay[d].total += v.total })
        const pm = {}
        ventas.forEach((v) => JSON.parse(v.detalle).forEach((it) => { (pm[it.nombre] ||= { nombre: it.nombre, cantidad: 0, ingresos: 0 }); pm[it.nombre].cantidad += Number(it.cantidad); pm[it.nombre].ingresos += Number(it.subtotal) }))
        return {
          ventasHoy,
          ventasPorHora: Object.values(byHour).sort((a, b) => a.hora.localeCompare(b.hora)),
          ventasPorDia: Object.values(byDay).sort((a, b) => a.dia.localeCompare(b.dia)),
          topProductos: Object.values(pm).sort((a, b) => b.cantidad - a.cantidad).slice(0, 5),
        }
      },
    },
    insights: {
      data: async () => ({
        ok: true, source: 'cloud',
        sales: ventas.map((v) => ({ ...v })),
        products: productos.map((p) => ({ ...p })),
        devices: devices.filter((d) => d.status === 'active').map(({ id, name }) => ({ id, name })),
      }),
      getPanel: async () => panel,
      setPanel: async (ids) => { panel = ids; return true },
    },
    ai: {
      chat: async () => { await wait(1200); return DEMO_REPLY },
      listModels: async () => ['demo'],
    },
    config: {
      get: async (k) => config[k] ?? null,
      set: async (k, v) => { config[k] = v; return true },
    },
    calendar: {
      getMonthSummary: async (year, month) => {
        const map = {}
        ventas.forEach((v) => {
          const d = parseUtc(v.fecha_hora)
          if (d.getFullYear() !== Number(year) || d.getMonth() + 1 !== Number(month)) return
          const k = localDay(d); (map[k] ||= { date: k, count: 0, total: 0 }); map[k].count++; map[k].total += v.total
        })
        return Object.values(map)
      },
      getDaySales: async (date) => ventas.filter((v) => localDay(parseUtc(v.fecha_hora)) === date).sort((a, b) => a.numero_orden - b.numero_orden).map((v) => ({ ...v })),
      getNote: async (date) => notes[date] || '',
      setNote: async (date, note) => { notes[date] = note; return true },
    },
    telemetry: {
      track: ok,
      getConsent: async () => consent,
      setConsent: async (v) => { consent = v; return true },
    },
    license: {
      init: async () => ({ ...ents }),
      getEntitlements: async () => ({ ...ents }),
      activate: async () => ({ ok: false, reason: 'demo' }),
      checkProductLimit: async () => ({ usage: productos.length, limit: Infinity, warning: false, blocked: false }),
    },
    device: {
      get: async () => ({ name: 'Caja principal', is_admin: true, multi: true }),
    },
    cajas: {
      list: async () => ({ ok: true, devices: devices.filter((d) => d.status !== 'removed').map((d) => ({ ...d })) }),
      approve: async (id, name) => { Object.assign(devices.find((d) => d.id === id), { status: 'active', name, last_seen: Date.now() }); return { ok: true } },
      rename: async (id, name) => { devices.find((d) => d.id === id).name = name; return { ok: true } },
      remove: async (id) => { devices.find((d) => d.id === id).status = 'removed'; return { ok: true } },
      summary: async (from, to) => {
        const mine = ventas.filter((v) => v.fecha_hora >= from && v.fecha_hora < to)
        const total = mine.reduce((s, v) => s + v.total, 0)
        const byDevice = [{ device_id: 'demo-admin', count: mine.length, total }]
        // La otra caja vende algo menos (datos de ejemplo).
        if (mine.length) byDevice.push({ device_id: 'demo-centro', count: Math.round(mine.length * 0.7), total: Math.round(total * 0.65 / 100) * 100 })
        return { ok: true, byDevice, sales: [] }
      },
      board: async () => ({
        ok: true,
        orders: [...pedidos.filter((p) => !p.hecho).map((p) => ({ ...p, device_id: 'demo-admin', local_id: p.id })), ...centroBoard]
          .sort((a, b) => a.creado_en.localeCompare(b.creado_en)),
      }),
    },
    db: {
      switchUser: async () => ({ ok: true }),
      closeUser: async () => ({ ok: true }),
    },
  }
}
