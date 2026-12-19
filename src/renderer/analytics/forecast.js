// Pronóstico diario. Entrena tres modelos con el historial del negocio, los prueba contra su propio pasado
// y se queda con el que menos se equivoca.
import { addDays, dayDate } from './prepare.js'

export const MIN_DAYS = 21       // días con ventas
export const MIN_DAYS_MONTH = 45 // para pronosticar 30 días
const HISTORY = 400              // lo más viejo ya no representa al negocio
const FOLD = 7, MAX_FOLDS = 8, MIN_TRAIN = 14

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0)
const clamp = (v) => (Number.isFinite(v) && v > 0 ? v : 0)

// 1) Promedio de las últimas 8 veces que fue ese mismo día de la semana.
function weekdayMean(y, h) {
  return Array.from({ length: h }, (_, i) => {
    const same = []
    for (let j = y.length + i - 7 * Math.ceil((i + 1) / 7); j >= 0 && same.length < 8; j -= 7) same.push(y[j])
    return mean(same)
  })
}

// 2) Holt-Winters aditivo semanal, con tendencia amortiguada.
const GRID = []
for (const a of [0.05, 0.15, 0.35]) for (const b of [0, 0.05]) for (const g of [0.05, 0.2]) GRID.push([a, b, g])
const DAMP = 0.95
function hwRun(y, [a, b, g]) {
  let level = mean(y.slice(0, 7)), trend = 0, sse = 0
  const season = y.slice(0, 7).map((v) => v - level)
  for (let i = 7; i < y.length; i++) {
    const s = season[i % 7], err = y[i] - (level + DAMP * trend + s)
    sse += err * err
    const prev = level
    level = a * (y[i] - s) + (1 - a) * (level + DAMP * trend)
    trend = b * (level - prev) + (1 - b) * DAMP * trend
    season[i % 7] = g * (y[i] - level) + (1 - g) * s
  }
  return { level, trend, season, sse }
}
function holtWinters(y, h) {
  const best = GRID.map((p) => hwRun(y, p)).reduce((a, b) => (b.sse < a.sse ? b : a))
  let damp = 0, k = 1
  return Array.from({ length: h }, (_, i) => { k *= DAMP; damp += k; return best.level + damp * best.trend + best.season[(y.length + i) % 7] })
}

// 3) Regresión ridge: tendencia, día de la semana y quincena (días de pago).
const features = (day, i, n) => {
  const d = dayDate(day), dom = d.getDate(), x = Array(10).fill(0)
  x[0] = 1; x[1] = i / n; x[2 + d.getDay()] = 1
  x[9] = dom >= 30 || dom <= 2 || (dom >= 15 && dom <= 17) ? 1 : 0
  return x
}
function solve(A, b) {
  const n = b.length
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r
    ;[A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]]
    for (let r = c + 1; r < n; r++) {
      const f = A[r][c] / A[c][c]
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k]
      b[r] -= f * b[c]
    }
  }
  for (let r = n - 1; r >= 0; r--) { for (let k = r + 1; k < n; k++) b[r] -= A[r][k] * b[k]; b[r] /= A[r][r] }
  return b
}
function ridge(y, h, days) {
  const from = Math.max(0, y.length - 182), n = y.length - from
  const A = Array.from({ length: 10 }, () => Array(10).fill(0)), b = Array(10).fill(0)
  for (let i = 0; i < n; i++) {
    const x = features(days[from + i], i, n)
    for (let r = 0; r < 10; r++) { b[r] += x[r] * y[from + i]; for (let c = 0; c < 10; c++) A[r][c] += x[r] * x[c] }
  }
  for (let r = 0; r < 10; r++) A[r][r] += r === 0 ? 1e-6 : 1
  const w = solve(A, b), last = days[y.length - 1]
  return Array.from({ length: h }, (_, i) => features(addDays(last, i + 1), n + i, n).reduce((s, v, k) => s + v * w[k], 0))
}

export const MODELS = { weekday: weekdayMean, seasonal: holtWinters, trend: ridge }

// Rueda el corte semana a semana: entrena con lo anterior, predice 7 días y compara con lo que pasó.
function backtest(model, y, days) {
  const errors = [], bias = []
  for (let f = 1; f <= MAX_FOLDS; f++) {
    const cut = y.length - f * FOLD
    if (cut < MIN_TRAIN) break
    const p = model(y.slice(0, cut), FOLD, days).map(clamp)
    const e = p.map((v, i) => y[cut + i] - v)
    errors.push(...e); bias.push(mean(e))
  }
  return { errors, bias, mae: mean(errors.map(Math.abs)) }
}

// series: [{ day, value }] de días completos y seguidos.
export function forecast(series, horizon = 7) {
  const s = series.slice(-HISTORY)
  const have = s.filter((p) => p.value > 0).length
  const need = horizon > 14 ? MIN_DAYS_MONTH : MIN_DAYS
  if (have < need || s.length < MIN_TRAIN + FOLD) return { ok: false, have, need }
  const y = s.map((p) => p.value), days = s.map((p) => p.day)
  const runs = Object.entries(MODELS).map(([name, fn]) => ({ name, fn, ...backtest(fn, y, days) }))
  const best = runs.reduce((a, b) => (b.mae < a.mae ? b : a))
  const rms = (a) => Math.sqrt(mean(a.map((v) => v * v)))
  const day = 1.28 * rms(best.errors) // rango donde cae cerca del 80% de los días
  const pts = best.fn(y, horizon, days).map(clamp)
  const total = pts.reduce((a, b) => a + b, 0)
  // Errores de cada día se compensan; los de nivel (toda la semana alta o baja) se suman.
  const spread = 1.28 * Math.sqrt(horizon * rms(best.errors) ** 2 + (horizon * rms(best.bias)) ** 2)
  const actual = mean(y.slice(-best.errors.length))
  return {
    ok: true, model: best.name, folds: best.bias.length,
    points: pts.map((v, i) => ({ day: addDays(days.at(-1), i + 1), value: v, low: clamp(v - day), high: v + day })),
    total, low: clamp(total - spread), high: total + spread,
    mae: best.mae, baseline: runs[0].mae, error: actual ? best.mae / actual : null,
  }
}
