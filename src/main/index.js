const { app, BrowserWindow, shell, ipcMain, dialog, safeStorage } = require('electron')
const { autoUpdater } = require('electron-updater')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { randomUUID } = require('crypto')
const Database = require('better-sqlite3')
const nacl = require('tweetnacl')

// ─── License verification (Ed25519 offline) ───────────────────────────────────
const _LIC_PUBLIC_KEY = Buffer.from('salFzThZYuhzlElqLbiaLx8Eqhq0lNzuly1rV9SbJWg=', 'base64')
const _LIC_GRACE_MS   = 7 * 24 * 60 * 60 * 1000
const _FOUNDER_EMAIL  = 'santiagomh295@gmail.com'

function _b64urlDecode(s) {
  const p = s.replace(/-/g, '+').replace(/_/g, '/')
  return Buffer.from(p + '='.repeat((4 - p.length % 4) % 4), 'base64')
}

function _verifyLicenseKey(key, email) {
  try {
    if (typeof key !== 'string' || !key.startsWith('YB1-')) return { valid: false, reason: 'invalid_format' }
    const rest = key.slice(4), dot = rest.lastIndexOf('.')
    if (dot === -1) return { valid: false, reason: 'invalid_format' }
    const payloadBytes = _b64urlDecode(rest.slice(0, dot))
    const sigBytes     = _b64urlDecode(rest.slice(dot + 1))
    if (!nacl.sign.detached.verify(payloadBytes, sigBytes, _LIC_PUBLIC_KEY))
      return { valid: false, reason: 'invalid_signature' }
    const payload = JSON.parse(payloadBytes.toString('utf8'))
    if (payload.email !== email) return { valid: false, reason: 'email_mismatch' }
    if (payload.expires_at) {
      const exp = new Date(payload.expires_at).getTime()
      if (Date.now() > exp + _LIC_GRACE_MS) return { valid: false, reason: 'expired', payload }
      return { valid: true, payload, grace: Date.now() > exp }
    }
    return { valid: true, payload, grace: false }
  } catch { return { valid: false, reason: 'parse_error' } }
}

// ─── Entitlements ─────────────────────────────────────────────────────────────
const _FREE_PRODUCT_WARNING = 35
const _FREE_PRODUCT_HARD    = 40
const _PRODUCT_LIMITS = { gratis: 40, pro: Infinity, negocios: Infinity, empresarial: Infinity }
let _currentEnts = null

function _founderEnts() {
  return { tier: 'empresarial', plan: 'lifetime', valid: true, grace: false, expires_at: null, founder: true }
}

function _loadEntitlements(db, userEmail) {
  if (userEmail && userEmail.toLowerCase() === _FOUNDER_EMAIL.toLowerCase()) {
    _currentEnts = _founderEnts(); return _currentEnts
  }
  try {
    const row = db.prepare('SELECT key FROM license ORDER BY id DESC LIMIT 1').get()
    if (row && row.key) {
      const r = _verifyLicenseKey(row.key, userEmail)
      if (r.valid) {
        _currentEnts = { tier: r.payload.tier, plan: r.payload.plan, valid: true,
          grace: r.grace, expires_at: r.payload.expires_at, founder: false }
        return _currentEnts
      }
    }
  } catch {}
  _currentEnts = { tier: 'gratis', plan: null, valid: false, grace: false, expires_at: null, founder: false }
  return _currentEnts
}

function _getEnts()              { return _currentEnts || { tier: 'gratis', plan: null, valid: false, grace: false, expires_at: null, founder: false } }
function _productLimit()         { return _PRODUCT_LIMITS[_getEnts().tier] ?? 40 }
function _productUsage(db)       { try { return db.prepare('SELECT COUNT(*) as n FROM productos').get().n } catch { return 0 } }
function _activateLicense(db, key, email) {
  const r = _verifyLicenseKey(key, email)
  if (!r.valid) return { ok: false, reason: r.reason }
  try {
    db.prepare('INSERT INTO license (key, activated_at) VALUES (?, ?)').run(key, new Date().toISOString())
    _loadEntitlements(db, email)
    return { ok: true, tier: r.payload.tier, plan: r.payload.plan }
  } catch { return { ok: false, reason: 'db_error' } }
}
// ─────────────────────────────────────────────────────────────────────────────

// ─── Servidor propio (Cloudflare): cuentas y telemetría ──────────────────────
const _API = 'https://api.yourbusinesspos.com'

async function _apiCall(method, route, body, token) {
  try {
    const res = await fetch(_API + route, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined
    })
    const data = await res.json().catch(() => ({}))
    return res.ok ? { ok: true, ...data } : { ok: false, error: data.error || `http_${res.status}` }
  } catch {
    return { ok: false, error: 'network' }
  }
}

// La sesión ({ token, user }) se guarda cifrada con el cifrado del sistema operativo.
const _sessionFile = () => path.join(app.getPath('userData'), 'session.bin')

function _readSession() {
  try {
    if (!safeStorage.isEncryptionAvailable()) return null
    return JSON.parse(safeStorage.decryptString(fs.readFileSync(_sessionFile())))
  } catch { return null }
}

function _writeSession(session) {
  try {
    if (!session) { fs.rmSync(_sessionFile(), { force: true }); return }
    // Sin cifrado disponible no se guarda: el usuario inicia sesión cada vez.
    if (safeStorage.isEncryptionAvailable())
      fs.writeFileSync(_sessionFile(), safeStorage.encryptString(JSON.stringify(session)))
  } catch (err) { console.error('[auth] writeSession', err) }
}

async function _authStart(route, email, password) {
  const r = await _apiCall('POST', route, { email, password, deviceId: getOrCreateDeviceId() })
  if (!r.ok) return r
  _writeSession({ token: r.token, user: r.user })
  return { ok: true, user: r.user }
}

// ─── Telemetry ────────────────────────────────────────────────────────────────
const _sessionId          = Date.now().toString()
let   _telDb              = null
let   _appVersion         = ''

function _initTelemetry(database, appVersion) {
  _telDb      = database
  _appVersion = appVersion || ''
  _telDb.exec(`
    CREATE TABLE IF NOT EXISTS telemetry_queue (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      event_name TEXT NOT NULL,
      params     TEXT NOT NULL,
      created_at TEXT NOT NULL,
      sent       INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS telemetry_meta (
      key   TEXT PRIMARY KEY,
      value TEXT
    );
  `)
}

function _getMeta(key) {
  if (!_telDb) return null
  const row = _telDb.prepare('SELECT value FROM telemetry_meta WHERE key = ?').get(key)
  return row ? row.value : null
}
function _setMeta(key, value) {
  if (!_telDb) return
  _telDb.prepare('INSERT OR REPLACE INTO telemetry_meta (key, value) VALUES (?, ?)').run(key, value)
}

function _getInstallId() {
  let id = _getMeta('install_id')
  if (!id) { id = randomUUID(); _setMeta('install_id', id) }
  return id
}

function telGetConsent() {
  const c = _getMeta('consent')
  if (c === null) return null
  return c === '1'
}
function telSetConsent(bool) { _setMeta('consent', bool ? '1' : '0') }

function _baseParams() {
  return {
    app_version:          _appVersion,
    os:                   process.platform,
    os_version:           os.release(),
    locale:               Intl.DateTimeFormat().resolvedOptions().locale,
    session_id:           _sessionId
  }
}

function telTrackEvent(name, params = {}) {
  if (!_telDb || telGetConsent() !== true) return
  try {
    _telDb.prepare(
      'INSERT INTO telemetry_queue (event_name, params, created_at) VALUES (?, ?, ?)'
    ).run(name, JSON.stringify({ ..._baseParams(), ...params }), new Date().toISOString())
  } catch (err) { console.error('[telemetry] trackEvent error:', err) }
}

function telTrackInstallIfNeeded() {
  if (_getMeta('install_event_sent') === '1') return
  if (telGetConsent() !== true) return
  telTrackEvent('app_installed', {})
  _setMeta('install_event_sent', '1')
}

async function telFlush() {
  if (!_telDb || telGetConsent() !== true) return
  try {
    const rows = _telDb.prepare(
      'SELECT * FROM telemetry_queue WHERE sent = 0 ORDER BY id ASC LIMIT 20'
    ).all()
    if (rows.length === 0) return
    const installId = _getInstallId()
    const events = rows.map(r => ({
      name:   r.event_name,
      params: (() => { try { return JSON.parse(r.params) } catch { return {} } })()
    }))
    const res = await fetch(`${_API}/telemetry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: installId, events })
    })
    if (res.ok) {
      const ids = rows.map(r => r.id)
      _telDb.prepare(`UPDATE telemetry_queue SET sent = 1 WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids)
    }
  } catch (err) { console.error('[telemetry] flush error:', err) }
}
// ─────────────────────────────────────────────────────────────────────────────

function getOrCreateDeviceId() {
  const deviceIdPath = path.join(app.getPath('userData'), 'device-id.txt')
  if (fs.existsSync(deviceIdPath)) return fs.readFileSync(deviceIdPath, 'utf8').trim()
  const id = randomUUID()
  fs.writeFileSync(deviceIdPath, id)
  return id
}

// --- Database setup ---
// appDb: shared per-device (telemetry only)
// userDb: per user account (all business data)
let db      = null  // alias for appDb, used by telemetry
let userDb  = null

function initAppDb() {
  const dbPath = path.join(app.getPath('userData'), 'yourbusiness.db')
  db = new Database(dbPath)
  // Only telemetry tables live here
}

function initUserDb(uid) {
  // Sanitize uid to safe filename chars
  const safe = uid.replace(/[^a-zA-Z0-9_-]/g, '_')
  const dbPath = path.join(app.getPath('userData'), `yourbusiness-${safe}.db`)
  const udb = new Database(dbPath)
  udb.exec(`
    CREATE TABLE IF NOT EXISTS negocio (
      id     INTEGER PRIMARY KEY,
      nombre TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS productos (
      id     INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      precio REAL NOT NULL CHECK(precio > 0)
    );
    CREATE TABLE IF NOT EXISTS ventas (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      numero_orden INTEGER NOT NULL,
      fecha_hora   DATETIME DEFAULT CURRENT_TIMESTAMP,
      total        REAL NOT NULL,
      detalle      TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pedidos (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      numero_orden INTEGER,
      total        REAL,
      detalle      TEXT,
      nota         TEXT NOT NULL DEFAULT '',
      hecho        INTEGER NOT NULL DEFAULT 0,
      creado_en    DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS calendar_notes (
      date TEXT PRIMARY KEY,
      note TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS license (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      key          TEXT NOT NULL,
      activated_at TEXT NOT NULL
    );
  `)
  // Migrations for existing installs
  const cols = udb.prepare('PRAGMA table_info(pedidos)').all().map(c => c.name)
  if (!cols.includes('numero_orden')) udb.exec('ALTER TABLE pedidos ADD COLUMN numero_orden INTEGER')
  if (!cols.includes('total'))        udb.exec('ALTER TABLE pedidos ADD COLUMN total REAL')
  if (!cols.includes('detalle'))      udb.exec('ALTER TABLE pedidos ADD COLUMN detalle TEXT')
  return udb
}

// --- IPC Handlers ---
function registerHandlers() {
  // Cuentas
  ipcMain.handle('auth:register', (_e, email, password) => _authStart('/auth/register', email, password))
  ipcMain.handle('auth:login',    (_e, email, password) => _authStart('/auth/login', email, password))

  // Al abrir la app: valida la sesión guardada. Sin internet, deja entrar con la última sesión válida.
  ipcMain.handle('auth:restore', async () => {
    const s = _readSession()
    if (!s?.token) return { ok: false }
    const r = await _apiCall('GET', '/auth/me', null, s.token)
    if (r.ok) { _writeSession({ token: s.token, user: r.user }); return { ok: true, user: r.user } }
    if (r.error === 'network' || r.error.startsWith('http_5')) return { ok: true, user: s.user, offline: true }
    _writeSession(null)
    return { ok: false }
  })

  ipcMain.handle('auth:logout', async () => {
    const s = _readSession()
    _writeSession(null)
    if (s?.token) await _apiCall('POST', '/auth/logout', null, s.token)
    return { ok: true }
  })

  ipcMain.handle('auth:resetRequest', (_e, email) => _apiCall('POST', '/auth/reset/request', { email }))
  ipcMain.handle('auth:resetConfirm', (_e, email, code, newPassword) =>
    _apiCall('POST', '/auth/reset/confirm', { email, code, newPassword }))

  ipcMain.handle('auth:changePassword', (_e, currentPassword, newPassword) =>
    _apiCall('POST', '/auth/password', { currentPassword, newPassword }, _readSession()?.token))

  ipcMain.handle('auth:changeEmail', async (_e, password, newEmail) => {
    const s = _readSession()
    const r = await _apiCall('POST', '/auth/email', { password, newEmail }, s?.token)
    if (r.ok) _writeSession({ token: s.token, user: r.user })
    return r
  })

  // Switch to per-user DB on login / clear on logout
  ipcMain.handle('db:switchUser', (_e, uid, userEmail) => {
    if (userDb) { try { userDb.close() } catch {} }
    userDb = initUserDb(uid)
    _loadEntitlements(userDb, userEmail)
    return { ok: true }
  })
  ipcMain.handle('db:closeUser', () => {
    if (userDb) { try { userDb.close() } catch {} userDb = null }
    _currentEnts = null
    return { ok: true }
  })

  ipcMain.handle('negocio:get', () => {
    try { return userDb.prepare('SELECT * FROM negocio LIMIT 1').get() || null }
    catch (err) { console.error('negocio:get', err); throw err }
  })

  ipcMain.handle('negocio:update', (_e, { nombre }) => {
    try {
      userDb.prepare('UPDATE negocio SET nombre = ? WHERE id = 1').run(nombre)
      return userDb.prepare('SELECT * FROM negocio LIMIT 1').get()
    } catch (err) { console.error('negocio:update', err); throw err }
  })

  ipcMain.handle('negocio:create', (_e, { nombre }) => {
    try {
      userDb.prepare('INSERT INTO negocio (nombre) VALUES (?)').run(nombre)
      return userDb.prepare('SELECT * FROM negocio LIMIT 1').get()
    } catch (err) { console.error('negocio:create', err); throw err }
  })

  ipcMain.handle('productos:getAll', () => {
    try { return userDb.prepare('SELECT * FROM productos ORDER BY nombre ASC').all() }
    catch (err) { console.error('productos:getAll', err); throw err }
  })

  ipcMain.handle('productos:create', (_e, { nombre, precio }) => {
    try {
      const used = _productUsage(userDb)
      const lim  = _productLimit()
      if (used >= lim) {
        return { __error: 'product_limit_reached', usage: used, limit: lim }
      }
      const r = userDb.prepare('INSERT INTO productos (nombre, precio) VALUES (?, ?)').run(nombre, precio)
      const newUsed = used + 1
      if (newUsed === _FREE_PRODUCT_WARNING) {
        telTrackEvent('product_limit_warning', { usage: newUsed, limit: lim })
      }
      return userDb.prepare('SELECT * FROM productos WHERE id = ?').get(r.lastInsertRowid)
    } catch (err) { console.error('productos:create', err); throw err }
  })

  ipcMain.handle('productos:update', (_e, { id, nombre, precio }) => {
    try {
      userDb.prepare('UPDATE productos SET nombre = ?, precio = ? WHERE id = ?').run(nombre, precio, id)
      return userDb.prepare('SELECT * FROM productos WHERE id = ?').get(id)
    } catch (err) { console.error('productos:update', err); throw err }
  })

  ipcMain.handle('productos:delete', (_e, { id }) => {
    try { userDb.prepare('DELETE FROM productos WHERE id = ?').run(id); return { ok: true } }
    catch (err) { console.error('productos:delete', err); throw err }
  })

  ipcMain.handle('ventas:create', (_e, { numero_orden, total, detalle }) => {
    try {
      const r = userDb
        .prepare('INSERT INTO ventas (numero_orden, total, detalle) VALUES (?, ?, ?)')
        .run(numero_orden, total, detalle)
      return userDb.prepare('SELECT * FROM ventas WHERE id = ?').get(r.lastInsertRowid)
    } catch (err) { console.error('ventas:create', err); throw err }
  })

  ipcMain.handle('ventas:getToday', () => {
    try {
      return userDb
        .prepare("SELECT * FROM ventas WHERE DATE(fecha_hora,'localtime') = DATE('now','localtime') ORDER BY numero_orden ASC")
        .all()
    } catch (err) { console.error('ventas:getToday', err); throw err }
  })

  // Siguiente número del día = el mayor ya usado hoy + 1 (no el conteo), así borrar una venta
  // nunca hace que se repita un número. También mira el Tablero, porque al borrar una venta
  // su pedido sigue ahí con ese número.
  ipcMain.handle('ventas:getNextOrder', () => {
    try {
      return userDb
        .prepare(`
          SELECT MAX(
            COALESCE((SELECT MAX(numero_orden) FROM ventas  WHERE DATE(fecha_hora,'localtime') = DATE('now','localtime')), 0),
            COALESCE((SELECT MAX(numero_orden) FROM pedidos WHERE DATE(creado_en,'localtime')  = DATE('now','localtime')), 0)
          ) + 1 as next
        `)
        .get().next
    } catch (err) { console.error('ventas:getNextOrder', err); throw err }
  })

  ipcMain.handle('ventas:delete', (_e, { id }) => {
    try { userDb.prepare('DELETE FROM ventas WHERE id = ?').run(id); return { ok: true } }
    catch (err) { console.error('ventas:delete', err); throw err }
  })

  // --- Pedidos (Tablero) ---
  ipcMain.handle('pedidos:getAll', () => {
    try { return userDb.prepare('SELECT * FROM pedidos ORDER BY hecho ASC, creado_en ASC').all() }
    catch (err) { console.error('pedidos:getAll', err); throw err }
  })

  ipcMain.handle('pedidos:create', (_e, { numero_orden, total, detalle, nota, hecho }) => {
    try {
      const r = userDb
        .prepare('INSERT INTO pedidos (numero_orden, total, detalle, nota, hecho) VALUES (?, ?, ?, ?, ?)')
        .run(numero_orden, total, detalle ?? null, nota ?? '', hecho ?? 0)
      return userDb.prepare('SELECT * FROM pedidos WHERE id = ?').get(r.lastInsertRowid)
    } catch (err) { console.error('pedidos:create', err); throw err }
  })

  ipcMain.handle('pedidos:update', (_e, { id, nota, hecho }) => {
    try {
      userDb.prepare('UPDATE pedidos SET nota = ?, hecho = ? WHERE id = ?').run(nota, hecho, id)
      return { ok: true }
    } catch (err) { console.error('pedidos:update', err); throw err }
  })

  ipcMain.handle('pedidos:delete', (_e, { id }) => {
    try { userDb.prepare('DELETE FROM pedidos WHERE id = ?').run(id); return { ok: true } }
    catch (err) { console.error('pedidos:delete', err); throw err }
  })

  // Telemetry
  ipcMain.handle('telemetry:track', (_e, name, params) => {
    telTrackEvent(name, params || {})
    return true
  })
  ipcMain.handle('telemetry:getConsent', () => telGetConsent())
  ipcMain.handle('telemetry:setConsent', (_e, val) => {
    telSetConsent(val)
    if (val) {
      telTrackEvent('app_opened', {})
      telTrackInstallIfNeeded()
      telFlush().catch(() => {})
    }
    return true
  })

  // Calendar
  ipcMain.handle('calendar:getMonthSummary', (_e, year, month) => {
    try {
      return userDb.prepare(`
        SELECT DATE(fecha_hora, 'localtime') as date,
               COUNT(*) as count,
               SUM(total) as total
        FROM ventas
        WHERE strftime('%Y', fecha_hora, 'localtime') = ?
          AND strftime('%m', fecha_hora, 'localtime') = ?
        GROUP BY DATE(fecha_hora, 'localtime')
      `).all(String(year), String(month).padStart(2, '0'))
    } catch (err) { console.error('calendar:getMonthSummary', err); throw err }
  })

  ipcMain.handle('calendar:getDaySales', (_e, date) => {
    try {
      return userDb.prepare(`
        SELECT * FROM ventas
        WHERE DATE(fecha_hora, 'localtime') = ?
        ORDER BY numero_orden ASC
      `).all(date)
    } catch (err) { console.error('calendar:getDaySales', err); throw err }
  })

  ipcMain.handle('calendar:getNote', (_e, date) => {
    try {
      const row = userDb.prepare('SELECT note FROM calendar_notes WHERE date = ?').get(date)
      return row ? row.note : ''
    } catch (err) { console.error('calendar:getNote', err); throw err }
  })

  ipcMain.handle('calendar:setNote', (_e, date, note) => {
    try {
      userDb.prepare('INSERT OR REPLACE INTO calendar_notes (date, note) VALUES (?, ?)').run(date, note)
      return true
    } catch (err) { console.error('calendar:setNote', err); throw err }
  })

  // Config (API keys, preferences)
  const getConfigPath = () => path.join(app.getPath('userData'), 'config.json')
  const readConfig = () => { try { return JSON.parse(fs.readFileSync(getConfigPath(), 'utf8')) } catch { return {} } }
  ipcMain.handle('config:get', (_e, key) => readConfig()[key] ?? null)
  ipcMain.handle('config:set', (_e, key, value) => {
    const cfg = readConfig()
    cfg[key] = value
    fs.writeFileSync(getConfigPath(), JSON.stringify(cfg))
    return true
  })

  // Analytics
  ipcMain.handle('analytics:getStats', () => {
    try {
      const ventasHoy = userDb.prepare(`
        SELECT COUNT(*) as count, COALESCE(SUM(total),0) as total
        FROM ventas WHERE DATE(fecha_hora,'localtime') = DATE('now','localtime')
      `).get()

      const ventasPorHora = userDb.prepare(`
        SELECT strftime('%H',fecha_hora,'localtime') as hora,
               COUNT(*) as count, COALESCE(SUM(total),0) as total
        FROM ventas WHERE DATE(fecha_hora,'localtime') = DATE('now','localtime')
        GROUP BY hora ORDER BY hora
      `).all()

      const ventasPorDia = userDb.prepare(`
        SELECT DATE(fecha_hora,'localtime') as dia,
               COUNT(*) as count, COALESCE(SUM(total),0) as total
        FROM ventas
        WHERE DATE(fecha_hora,'localtime') >= DATE('now','localtime','-6 days')
        GROUP BY dia ORDER BY dia
      `).all()

      const todasVentas = userDb.prepare('SELECT detalle FROM ventas').all()
      const pm = {}
      todasVentas.forEach(v => {
        try {
          JSON.parse(v.detalle).forEach(item => {
            if (!pm[item.nombre]) pm[item.nombre] = { nombre: item.nombre, cantidad: 0, ingresos: 0 }
            pm[item.nombre].cantidad += Number(item.cantidad)
            pm[item.nombre].ingresos += Number(item.subtotal)
          })
        } catch {}
      })
      const topProductos = Object.values(pm).sort((a, b) => b.cantidad - a.cantidad).slice(0, 5)

      return { ventasHoy, ventasPorHora, ventasPorDia, topProductos }
    } catch (err) { console.error('analytics:getStats', err); throw err }
  })

  // List available Gemini models for a key
  ipcMain.handle('ai:listModels', async (_e, apiKey) => {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`)
    const data = await res.json()
    if (!res.ok) throw new Error(data.error?.message || 'Error listando modelos')
    return data.models
      .filter(m => m.supportedGenerationMethods?.includes('generateContent'))
      .map(m => m.name.replace('models/', ''))
  })

  // AI Chat via Google Gemini API (free tier) — auto-detects available model
  ipcMain.handle('ai:chat', async (_e, { messages, apiKey, businessContext }) => {
    if (!['pro', 'negocios', 'empresarial'].includes(_getEnts().tier))
      throw new Error('El Análisis IA está disponible en los planes Pro y Negocios.')
    const BASE = 'https://generativelanguage.googleapis.com/v1beta/models'
    const CANDIDATES = [
      'gemini-2.0-flash-lite',
      'gemini-2.0-flash',
      'gemini-1.5-flash',
      'gemini-1.5-flash-latest',
      'gemini-1.5-flash-8b',
      'gemini-1.0-pro',
    ]

    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: businessContext }] },
      contents: messages.map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }]
      }))
    })

    // Discover available models for this key dynamically
    const listRes = await fetch(`${BASE}?key=${apiKey}`)
    if (listRes.ok) {
      const listData = await listRes.json()
      const available = (listData.models || [])
        .filter(m => m.supportedGenerationMethods?.includes('generateContent'))
        .map(m => m.name.replace('models/', ''))
      CANDIDATES.unshift(...available)
    }

    let lastErr = ''
    const tried = new Set()
    for (const model of CANDIDATES) {
      if (tried.has(model)) continue
      tried.add(model)
      const res = await fetch(`${BASE}/${model}:generateContent?key=${apiKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body
      })
      if (res.ok) {
        const data = await res.json()
        return data.candidates[0].content.parts[0].text
      }
      const err = await res.json().catch(() => ({}))
      lastErr = err.error?.message || `Error ${res.status}`
      if (lastErr.includes('not found') || lastErr.includes('not supported') || lastErr.includes('quota')) continue
      break
    }
    throw new Error(lastErr)
  })

  // License & Entitlements
  ipcMain.handle('license:init', (_e, userEmail) => {
    const prev   = _getEnts()
    const result = _loadEntitlements(userDb, userEmail)
    if (prev.tier !== 'gratis' && result.tier === 'gratis' && !result.founder) {
      telTrackEvent('license_expired',   { prev_tier: prev.tier })
      telTrackEvent('downgrade_to_free', { prev_tier: prev.tier })
    }
    return result
  })

  ipcMain.handle('license:getEntitlements', () => _getEnts())

  ipcMain.handle('license:activate', (_e, key, userEmail) => {
    const result = _activateLicense(userDb, key, userEmail)
    if (result.ok) telTrackEvent('license_activated', { tier: result.tier, plan: result.plan })
    return result
  })

  ipcMain.handle('license:checkProductLimit', () => {
    const used = _productUsage(userDb)
    const lim  = _productLimit()
    return {
      usage:   used,
      limit:   lim,
      warning: used >= _FREE_PRODUCT_WARNING && lim < Infinity,
      blocked: used >= lim,
    }
  })
}

// --- Modo grabación de video (ventana vertical 9:16) ---
// Pon en false para volver a la app normal
const MODO_GRABACION = false

// --- Window ---
function createWindow() {
  const win = new BrowserWindow({
    // Valores normales (restaurar cuando MODO_GRABACION = false):
    // width: 1200, height: 700, minWidth: 900, minHeight: 600,
    ...(MODO_GRABACION
      ? { width: 608, height: 1080, minWidth: 608, minHeight: 600 }
      : { width: 1200, height: 700, minWidth: 900, minHeight: 600 }),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    },
    titleBarStyle: 'default',
    show: false
  })

  win.once('ready-to-show', () => win.show())

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

function setupUpdater() {
  autoUpdater.checkForUpdatesAndNotify()

  autoUpdater.on('update-downloaded', () => {
    dialog.showMessageBox({
      type: 'info',
      title: 'Actualización lista',
      message: 'Hay una nueva versión de Your Business lista para instalar.',
      detail: '¿Quieres reiniciar ahora para actualizar?',
      buttons: ['Reiniciar ahora', 'Después'],
      defaultId: 0
    }).then(({ response }) => {
      if (response === 0) autoUpdater.quitAndInstall()
    })
  })
}

app.whenReady().then(() => {
  initAppDb()
  _initTelemetry(db, app.getVersion())
  registerHandlers()
  createWindow()
  if (app.isPackaged) setupUpdater()

  // Track startup; no-ops if consent hasn't been given yet
  telTrackEvent('app_opened', {})
  telTrackInstallIfNeeded()
  telFlush().catch(() => {})
  setInterval(() => telFlush().catch(() => {}), 5 * 60 * 1000)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
