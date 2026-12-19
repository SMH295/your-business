const { app, BrowserWindow, shell, ipcMain, dialog, safeStorage } = require('electron')
const { autoUpdater } = require('electron-updater')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { randomUUID, createHash } = require('crypto')
const Database = require('better-sqlite3')
const nacl = require('tweetnacl')

// ─── License verification (Ed25519 offline) ───────────────────────────────────
const _LIC_PUBLIC_KEY = Buffer.from('salFzThZYuhzlElqLbiaLx8Eqhq0lNzuly1rV9SbJWg=', 'base64')
const _LIC_GRACE_MS   = 7 * 24 * 60 * 60 * 1000
// Llave de PRUEBA (la de api/test): solo sin empaquetar y contra un servidor local, nunca en la app instalada.
const _LIC_TEST_KEY = !app.isPackaged && /^http:\/\/localhost[:/]/.test(process.env.YB_API || '')
  ? Buffer.from('AQrnCfFLpfUdY9muPhjyic9UVWJvn3pzPzho0BjLioI=', 'base64') : null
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
    if (!nacl.sign.detached.verify(payloadBytes, sigBytes, _LIC_PUBLIC_KEY) &&
        !(_LIC_TEST_KEY && nacl.sign.detached.verify(payloadBytes, sigBytes, _LIC_TEST_KEY)))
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
// En desarrollo se puede apuntar a un servidor local (YB_API=http://localhost:5173); la app instalada siempre usa el real.
const _API = (!app.isPackaged && process.env.YB_API) || 'https://api.yourbusinesspos.com'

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
  _writeSession({ token: r.token, user: r.user, device: r.device })
  return { ok: true, user: r.user }
}

// ─── Cajas (plan Negocios) ───────────────────────────────────────────────────
// Solo cuando el SERVIDOR confirma Negocios/Empresarial se sincroniza con la nube;
// en Gratis y Pro todo sigue solo en este computador.
let _multi = false
let _lastPull = 0
const _isAdmin = () => _readSession()?.device?.is_admin !== false
const _token   = () => _readSession()?.token
// Se guarda lo último que confirmó el servidor: si la app abre sin internet, una caja de Negocios sigue siéndolo
// (no cambia el catálogo por su cuenta ni cree que es la única).
const _setMulti = (v) => { _multi = !!v; _writeSession({ ..._readSession(), multi: _multi }) }

// Lee la licencia que el servidor tiene para la cuenta. Si el servidor tiene clave y aquí no, la guarda
// (así las cajas reciben el plan sin pegar la clave); si aquí hay una válida que el servidor no tiene, se la envía.
async function _cloudLicense(email) {
  const s = _readSession()
  if (!s?.token || !userDb) return
  const r = await _apiCall('GET', '/license', null, s.token)
  if (!r.ok) return
  _writeSession({ ...s, device: r.device })
  _setMulti(r.multi)
  const local = userDb.prepare('SELECT key FROM license ORDER BY id DESC LIMIT 1').get()?.key
  if (r.key && r.key !== local && _verifyLicenseKey(r.key, email).valid) {
    userDb.prepare('INSERT INTO license (key, activated_at) VALUES (?, ?)').run(r.key, new Date().toISOString())
  } else if (local && local !== r.key && _verifyLicenseKey(local, email).valid) {
    const p = await _apiCall('POST', '/license', { key: local }, s.token)
    if (p.ok) _setMulti(p.multi)
  }
}

function _replaceCatalog(products) {
  userDb.transaction(() => {
    userDb.prepare('DELETE FROM productos').run()
    const ins = userDb.prepare('INSERT INTO productos (id, nombre, precio, costo, categoria, imagen) VALUES (?, ?, ?, ?, ?, ?)')
    for (const p of products) ins.run(p.id, p.nombre, p.precio, p.costo ?? null, p.categoria ?? '', p.imagen ?? null)
    _dropUnusedImages()
  })()
}

// ─── Imágenes de productos ───
// El producto guarda solo el id (huella del contenido); la imagen va aparte y llega ya reducida desde la pantalla.
const _IMAGE_RE = /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/
const _validImage = (d) => typeof d === 'string' && d.length <= 82000 && _IMAGE_RE.test(d)
const _imageId = (d) => createHash('sha256').update(d).digest('hex')
const _dropUnusedImages = () =>
  userDb.prepare('DELETE FROM imagenes WHERE id NOT IN (SELECT imagen FROM productos WHERE imagen IS NOT NULL)').run()

function _saveImage(data) {
  if (!_validImage(data)) throw new Error('invalid_image')
  const id = _imageId(data)
  userDb.prepare('INSERT OR IGNORE INTO imagenes (id, data) VALUES (?, ?)').run(id, data)
  return id
}

// Baja solo las que faltan en este computador. Si una falla, se reintenta en la próxima vuelta.
async function _pullImages() {
  const missing = userDb.prepare('SELECT DISTINCT imagen AS id FROM productos WHERE imagen IS NOT NULL AND imagen NOT IN (SELECT id FROM imagenes)').all()
  for (const { id } of missing) {
    const r = await _apiCall('GET', `/products/image?id=${id}`, null, _token())
    if (r.error === 'network') return
    if (r.ok && _validImage(r.data) && _imageId(r.data) === id) _saveImage(r.data)
  }
}

async function _pullCatalog() {
  let r = await _apiCall('GET', '/products', null, _token())
  if (!r.ok) return _cloudError(r)
  // Primera vez: el catálogo de la caja administradora pasa a ser el de todo el negocio.
  if (!r.products.length && _isAdmin()) {
    const local = userDb.prepare('SELECT nombre, precio, costo, categoria, imagen FROM productos').all()
    if (!local.length) { _lastPull = Date.now(); return }
    for (const { data } of userDb.prepare('SELECT data FROM imagenes').all()) {
      const up = await _apiCall('POST', '/products/image', { data }, _token())
      if (!up.ok) return _cloudError(up) // sin las imágenes no se sube el catálogo: se perderían aquí
    }
    r = await _apiCall('POST', '/products', { action: 'seed', products: local }, _token())
    if (!r.ok) return
  }
  _replaceCatalog(r.products)
  await _pullImages()
  _lastPull = Date.now()
}

// Envía ventas, cambios del Tablero y borrados pendientes, de a 100.
async function _pushPending() {
  for (let round = 0; round < 50; round++) {
    const sales  = userDb.prepare('SELECT id AS local_id, numero_orden, fecha_hora, total, detalle FROM ventas WHERE synced = 0 LIMIT 100').all()
    const orders = userDb.prepare('SELECT id AS local_id, numero_orden, total, detalle, nota, hecho, creado_en FROM pedidos WHERE synced = 0 LIMIT 100').all()
    const dels   = userDb.prepare('SELECT kind, local_id FROM sync_deleted LIMIT 100').all()
    if (!sales.length && !orders.length && !dels.length) return
    const r = await _apiCall('POST', '/sync/push', {
      sales: sales.map(v => ({ ...v, detalle: v.detalle.length > 20000 ? '[]' : v.detalle })),
      orders: orders.map(o => ({ ...o, hecho: !!o.hecho, nota: o.nota.slice(0, 1000), detalle: o.detalle && o.detalle.length > 20000 ? null : o.detalle })),
      deletedSales:  dels.filter(d => d.kind === 'venta').map(d => d.local_id),
      deletedOrders: dels.filter(d => d.kind === 'pedido').map(d => d.local_id),
    }, _token())
    if (!r.ok) return _cloudError(r)
    userDb.transaction(() => {
      for (const v of sales) userDb.prepare('UPDATE ventas SET synced = 1 WHERE id = ?').run(v.local_id)
      // Si el pedido cambió mientras se enviaba, queda pendiente para la próxima vuelta.
      for (const o of orders) userDb.prepare('UPDATE pedidos SET synced = 1 WHERE id = ? AND nota = ? AND hecho = ?').run(o.local_id, o.nota, o.hecho)
      for (const d of dels) userDb.prepare('DELETE FROM sync_deleted WHERE kind = ? AND local_id = ?').run(d.kind, d.local_id)
    })()
  }
}

// Ventas de todas las cajas (13 meses) para Inteligencia.
// shortcut: se guardan en memoria; la primera vez baja todo y luego solo los últimos 8 días. Si un negocio pasa
// de unas 200.000 ventas al año, conviene guardarlas en disco.
let _cloudCache = null // { uid, sales: Map, at }
async function _cloudSales(force) {
  await _syncNow()
  const uid = _readSession()?.user?.id
  const dbTime = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19)
  const list = await _apiCall('GET', '/devices', null, _token())
  if (!list.ok) return null
  const fresh = _cloudCache?.uid === uid
  if (!fresh || force || Date.now() - _cloudCache.at > 60_000) {
    const from = dbTime(Date.now() - (fresh ? 8 : 395) * 864e5)
    const got = []
    let q = { from }
    while (q) {
      const r = await _apiCall('GET', `/admin/sales?${new URLSearchParams(q)}`, null, _token())
      if (!r.ok) return null
      got.push(...r.sales); q = r.next
    }
    const sales = fresh ? _cloudCache.sales : new Map()
    for (const [k, s] of sales) if (s.fecha_hora >= from) sales.delete(k) // así también se van las borradas
    for (const s of got) sales.set(`${s.device_id}:${s.local_id}`, s)
    _cloudCache = { uid, sales, at: Date.now() }
  }
  return { sales: [..._cloudCache.sales.values()], devices: list.devices.filter((d) => d.status === 'active').map(({ id, name }) => ({ id, name })) }
}

function _cloudError(r) {
  // La caja fue quitada, la sesión cerró o el plan venció: deja de sincronizar (lo pendiente queda guardado).
  if (['unauthorized', 'device_removed', 'plan_required'].includes(r.error)) _multi = false
}

let _syncing = null
function _syncNow({ pull = false } = {}) {
  if (!_multi || !userDb) return Promise.resolve()
  if (_syncing) return _syncing
  _syncing = (async () => {
    try {
      await _pushPending()
      if (pull || Date.now() - _lastPull > 5 * 60_000) await _pullCatalog()
    } catch (err) { console.error('[sync]', err) }
    finally { _syncing = null }
  })()
  return _syncing
}
let _syncTimer = null
const _syncSoon = () => { clearTimeout(_syncTimer); _syncTimer = setTimeout(() => _syncNow(), 1500) }

// Al borrar algo que ya estaba en la nube, se anota para borrarlo allá también.
function _trackDelete(table, kind, id) {
  if (userDb.prepare(`SELECT synced FROM ${table} WHERE id = ?`).get(id)?.synced)
    userDb.prepare('INSERT INTO sync_deleted (kind, local_id) VALUES (?, ?)').run(kind, id)
}

// Con Negocios el catálogo vive en la nube y solo la caja administradora lo cambia.
async function _cloudProduct(body) {
  if (!_isAdmin()) return { __error: 'admin_only' }
  if (body.imagen) {
    const up = await _apiCall('POST', '/products/image', { data: body.imagen }, _token())
    if (!up.ok) return { __error: up.error }
    _saveImage(body.imagen)
    body = { ...body, imagen: up.id }
  }
  const r = await _apiCall('POST', '/products', body, _token())
  if (!r.ok) return { __error: r.error }
  _replaceCatalog(r.products)
  return r
}
// ─────────────────────────────────────────────────────────────────────────────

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
  // Cajas (Negocios): qué falta enviar a la nube. En pedidos, synced = 0 también marca "cambió".
  if (!cols.includes('synced')) udb.exec('ALTER TABLE pedidos ADD COLUMN synced INTEGER NOT NULL DEFAULT 0')
  if (!udb.prepare('PRAGMA table_info(ventas)').all().some(c => c.name === 'synced'))
    udb.exec('ALTER TABLE ventas ADD COLUMN synced INTEGER NOT NULL DEFAULT 0')
  // 1.3.0: costo, categoría e imagen de productos; tipo de negocio y panel de Inteligencia (NULL = el de fábrica).
  const addCol = (table, col, type) => {
    if (!udb.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col)) udb.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`)
  }
  addCol('productos', 'costo', 'REAL')
  addCol('productos', 'categoria', "TEXT NOT NULL DEFAULT ''")
  addCol('productos', 'imagen', 'TEXT')
  addCol('negocio', 'tipo', 'TEXT')
  addCol('negocio', 'panel', 'TEXT')
  udb.exec('CREATE TABLE IF NOT EXISTS imagenes (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  udb.exec('CREATE TABLE IF NOT EXISTS sync_deleted (kind TEXT NOT NULL, local_id INTEGER NOT NULL)')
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
    if (r.ok) { _writeSession({ ...s, user: r.user, device: r.device }); return { ok: true, user: r.user } }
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
    if (r.ok) _writeSession({ ...s, user: r.user })
    return r
  })

  // Switch to per-user DB on login / clear on logout
  ipcMain.handle('db:switchUser', (_e, uid, userEmail) => {
    if (userDb) { try { userDb.close() } catch {} }
    _multi = _readSession()?.multi === true
    _lastPull = 0
    userDb = initUserDb(uid)
    _loadEntitlements(userDb, userEmail)
    return { ok: true }
  })
  ipcMain.handle('db:closeUser', () => {
    if (userDb) { try { userDb.close() } catch {} userDb = null }
    _currentEnts = null
    _multi = false
    _lastPull = 0
    return { ok: true }
  })

  ipcMain.handle('negocio:get', () => {
    try { return userDb.prepare('SELECT * FROM negocio LIMIT 1').get() || null }
    catch (err) { console.error('negocio:get', err); throw err }
  })

  ipcMain.handle('negocio:update', (_e, { nombre, tipo }) => {
    try {
      userDb.prepare('UPDATE negocio SET nombre = COALESCE(?, nombre), tipo = COALESCE(?, tipo) WHERE id = 1').run(nombre ?? null, tipo ?? null)
      return userDb.prepare('SELECT * FROM negocio LIMIT 1').get()
    } catch (err) { console.error('negocio:update', err); throw err }
  })

  ipcMain.handle('negocio:create', (_e, { nombre, tipo }) => {
    try {
      userDb.prepare('INSERT INTO negocio (nombre, tipo) VALUES (?, ?)').run(nombre, tipo ?? null)
      return userDb.prepare('SELECT * FROM negocio LIMIT 1').get()
    } catch (err) { console.error('negocio:create', err); throw err }
  })

  ipcMain.handle('productos:getAll', () => {
    try { return userDb.prepare('SELECT * FROM productos ORDER BY nombre ASC').all() }
    catch (err) { console.error('productos:getAll', err); throw err }
  })

  ipcMain.handle('productos:image', (_e, id) => userDb.prepare('SELECT data FROM imagenes WHERE id = ?').get(id)?.data ?? null)

  // imagen: sin definir = no cambia, null = quitar, "data:image/..." = nueva.
  ipcMain.handle('productos:create', async (_e, { nombre, precio, costo = null, categoria = '', imagen }) => {
    if (_multi) return _cloudProduct({ action: 'create', nombre, precio, costo, categoria, imagen })
    try {
      const used = _productUsage(userDb)
      const lim  = _productLimit()
      if (used >= lim) {
        return { __error: 'product_limit_reached', usage: used, limit: lim }
      }
      const r = userDb.prepare('INSERT INTO productos (nombre, precio, costo, categoria, imagen) VALUES (?, ?, ?, ?, ?)')
        .run(nombre, precio, costo, categoria, imagen ? _saveImage(imagen) : null)
      const newUsed = used + 1
      if (newUsed === _FREE_PRODUCT_WARNING) {
        telTrackEvent('product_limit_warning', { usage: newUsed, limit: lim })
      }
      return userDb.prepare('SELECT * FROM productos WHERE id = ?').get(r.lastInsertRowid)
    } catch (err) { console.error('productos:create', err); throw err }
  })

  ipcMain.handle('productos:update', async (_e, { id, nombre, precio, costo = null, categoria = '', imagen }) => {
    if (_multi) return _cloudProduct({ action: 'update', id, nombre, precio, costo, categoria, imagen })
    try {
      userDb.prepare('UPDATE productos SET nombre = ?, precio = ?, costo = ?, categoria = ? WHERE id = ?').run(nombre, precio, costo, categoria, id)
      if (imagen !== undefined) {
        userDb.prepare('UPDATE productos SET imagen = ? WHERE id = ?').run(imagen ? _saveImage(imagen) : null, id)
        _dropUnusedImages()
      }
      return userDb.prepare('SELECT * FROM productos WHERE id = ?').get(id)
    } catch (err) { console.error('productos:update', err); throw err }
  })

  ipcMain.handle('productos:delete', async (_e, { id }) => {
    if (_multi) return _cloudProduct({ action: 'delete', id })
    try { userDb.prepare('DELETE FROM productos WHERE id = ?').run(id); _dropUnusedImages(); return { ok: true } }
    catch (err) { console.error('productos:delete', err); throw err }
  })

  ipcMain.handle('ventas:create', (_e, { numero_orden, total, detalle }) => {
    try {
      const r = userDb
        .prepare('INSERT INTO ventas (numero_orden, total, detalle) VALUES (?, ?, ?)')
        .run(numero_orden, total, detalle)
      _syncSoon()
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
    try {
      _trackDelete('ventas', 'venta', id)
      userDb.prepare('DELETE FROM ventas WHERE id = ?').run(id)
      _syncSoon()
      return { ok: true }
    }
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
      _syncSoon()
      return userDb.prepare('SELECT * FROM pedidos WHERE id = ?').get(r.lastInsertRowid)
    } catch (err) { console.error('pedidos:create', err); throw err }
  })

  ipcMain.handle('pedidos:update', (_e, { id, nota, hecho }) => {
    try {
      userDb.prepare('UPDATE pedidos SET nota = ?, hecho = ?, synced = 0 WHERE id = ?').run(nota, hecho, id)
      _syncSoon()
      return { ok: true }
    } catch (err) { console.error('pedidos:update', err); throw err }
  })

  ipcMain.handle('pedidos:delete', (_e, { id }) => {
    try {
      _trackDelete('pedidos', 'pedido', id)
      userDb.prepare('DELETE FROM pedidos WHERE id = ?').run(id)
      _syncSoon()
      return { ok: true }
    }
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

  // Inteligencia (Negocios): entrega ventas y catálogo; los cálculos se hacen en la pantalla (src/renderer/analytics).
  ipcMain.handle('insights:data', async (_e, force) => {
    if (!['negocios', 'empresarial'].includes(_getEnts().tier)) return { ok: false, error: 'plan_required' }
    if (_multi && !_isAdmin()) return { ok: false, error: 'admin_only' }
    const products = () => userDb.prepare('SELECT nombre, precio, costo, categoria FROM productos').all()
    if (_multi) {
      const cloud = await _cloudSales(force === true)
      if (cloud) return { ok: true, source: 'cloud', products: products(), ...cloud }
    }
    const sales = userDb.prepare("SELECT fecha_hora, total, detalle FROM ventas WHERE fecha_hora >= datetime('now', '-395 days') ORDER BY fecha_hora").all()
    return { ok: true, source: _multi ? 'offline' : 'local', products: products(), devices: [], sales }
  })
  ipcMain.handle('insights:getPanel', () => { try { return JSON.parse(userDb.prepare('SELECT panel FROM negocio LIMIT 1').get()?.panel ?? 'null') } catch { return null } })
  ipcMain.handle('insights:setPanel', (_e, ids) => { userDb.prepare('UPDATE negocio SET panel = ? WHERE id = 1').run(JSON.stringify(ids)); return true })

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
  ipcMain.handle('license:init', async (_e, userEmail) => {
    await _cloudLicense(userEmail).catch(err => console.error('[license] cloud', err))
    if (_multi) await _syncNow({ pull: true })
    const prev   = _getEnts()
    const result = _loadEntitlements(userDb, userEmail)
    if (prev.tier !== 'gratis' && result.tier === 'gratis' && !result.founder) {
      telTrackEvent('license_expired',   { prev_tier: prev.tier })
      telTrackEvent('downgrade_to_free', { prev_tier: prev.tier })
    }
    return result
  })

  ipcMain.handle('license:getEntitlements', () => _getEnts())

  ipcMain.handle('license:activate', async (_e, key, userEmail) => {
    const result = _activateLicense(userDb, key, userEmail)
    if (result.ok) {
      telTrackEvent('license_activated', { tier: result.tier, plan: result.plan })
      const r = await _apiCall('POST', '/license', { key: key.trim() }, _token())
      if (r.ok && r.multi) { _setMulti(true); await _syncNow({ pull: true }) }
    }
    return result
  })

  // Cajas: datos de esta caja y panel del administrador (el servidor comprueba que sea la administradora).
  ipcMain.handle('device:get', () => ({ name: 'Caja principal', is_admin: true, ..._readSession()?.device, multi: _multi }))
  ipcMain.handle('cajas:list',    ()             => _apiCall('GET', '/devices', null, _token()))
  ipcMain.handle('cajas:approve', (_e, id, name) => _apiCall('POST', '/devices/approve', { id, name }, _token()))
  ipcMain.handle('cajas:rename',  (_e, id, name) => _apiCall('POST', '/devices/rename', { id, name }, _token()))
  ipcMain.handle('cajas:remove',  (_e, id)       => _apiCall('POST', '/devices/remove', { id }, _token()))
  ipcMain.handle('cajas:summary', async (_e, from, to) => {
    await _syncNow() // que las ventas de esta misma caja ya estén incluidas
    return _apiCall('GET', `/admin/summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, null, _token())
  })
  ipcMain.handle('cajas:board', () => _apiCall('GET', '/admin/board', null, _token()))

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

// Sin firma de Apple, macOS no deja que la app se actualice sola: se avisa y se abre la página de descarga.
async function checkMacUpdate() {
  try {
    const r = await fetch('https://api.github.com/repos/SMH295/your-business/releases/latest')
    const { tag_name: tag, assets = [] } = await r.json()
    const n = (v) => v.replace(/^v/, '').split('.').reduce((a, x) => a * 1000 + Number(x), 0)
    if (!r.ok || !(n(tag) > n(app.getVersion())) || !assets.some((a) => a.name.endsWith('.dmg'))) return
    const { response } = await dialog.showMessageBox({
      type: 'info', title: 'Actualización disponible',
      message: `Ya está disponible Your Business ${tag}.`,
      detail: 'Descárgala y arrástrala a Aplicaciones para reemplazar la anterior. Tus datos se conservan.',
      buttons: ['Descargar', 'Después'], defaultId: 0
    })
    if (response === 0) shell.openExternal('https://yourbusinesspos.com/#download')
  } catch (err) { console.error('[mac-update]', err) }
}

function setupUpdater() {
  if (process.platform === 'darwin') return checkMacUpdate()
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
  setInterval(() => _syncNow(), 30 * 1000) // solo llama al servidor si hay algo pendiente (y el catálogo cada 5 min)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
