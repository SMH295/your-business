// Abre la app ya empaquetada y comprueba que arranca, dibuja la pantalla y guarda en su base de datos.
// Uso: node scripts/smoke-packaged.mjs <ejecutable> <captura.png>
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
const [exe, shot] = process.argv.slice(2), PORT = 9444
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
const app = spawn(exe, [`--user-data-dir=${mkdtempSync(tmpdir() + '/yb-')}`, `--remote-debugging-port=${PORT}`], { env, stdio: 'inherit' })
const until = async (what, f) => { let err; for (const end = Date.now() + 60_000; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) { try { const v = await f(); if (v) return v } catch (e) { err = e } } throw new Error(`no llegó: ${what} ${err ?? ''}`) }
try {
  const page = await until('ventana', async () => (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page'))
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r, { once: true }))
  let id = 0
  const send = (method, params) => new Promise((res) => { const my = ++id; ws.addEventListener('message', function on(e) { const m = JSON.parse(e.data); if (m.id === my) { ws.removeEventListener('message', on); res(m.result) } }); ws.send(JSON.stringify({ id: my, method, params })) })
  const ev = async (fn) => { const r = await send('Runtime.evaluate', { expression: `(${fn})()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value }
  await until('pantalla de inicio', () => ev(() => /Iniciar sesión|Sign in/i.test(document.body.innerText)))
  const r = await ev(async () => {
    const a = window.api
    await a.db.switchUser('prueba-empaquetada', 'prueba@example.com')
    await a.negocio.create({ nombre: 'Prueba', tipo: 'tienda' })
    await a.productos.create({ nombre: 'Café', precio: 3000, costo: 1200, categoria: 'Bebidas' })
    const detalle = JSON.stringify([{ nombre: 'Café', precio: 3000, cantidad: 2, subtotal: 6000, costo: 1200 }])
    await a.ventas.create({ numero_orden: 1, total: 6000, detalle })
    return { negocio: await a.negocio.get(), productos: await a.productos.getAll(), ventas: await a.ventas.getToday(), insights: await a.insights.data() }
  })
  assert.equal(r.negocio.tipo, 'tienda'); assert.equal(r.productos[0].costo, 1200); assert.equal(JSON.stringify(r.ventas).includes('6000'), true)
  assert.equal(r.insights.error, 'plan_required') // sin licencia, Inteligencia no entrega datos
  const png = await send('Page.captureScreenshot', { format: 'png' }); if (shot) writeFileSync(shot, Buffer.from(png.data, 'base64'))
  console.log('La app empaquetada abre y guarda datos:', r.ventas)
} catch (e) { console.error(e); process.exitCode = 1 } finally { app.kill() }
process.exit()
