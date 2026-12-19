// Hallazgos: frases cortas con su evidencia. Cada uno apunta al análisis que lo demuestra.
import { ANALYSES, basket, defaultPanel } from './catalog.js'
import { MEASURES, dailySeries, addDays } from './prepare.js'
import { bestWeekday, movers, pareto, peakHours, stopped } from './patterns.js'

const p = (v, f) => ({ v, f })

export function insights(ctx, businessType) {
  const out = []
  const add = (id, analysis, score, params) => out.push({ id, analysis, score, params })
  const all = ctx.by('all').get('all')

  const f = ctx.forecast(7)
  if (f.ok && f.total > 0) {
    const last = dailySeries(ctx.all, addDays(ctx.today, -7), addDays(ctx.today, -1)).reduce((s, d) => s + d.value, 0)
    add('forecast', 'forecast7', 90, { low: p(f.low, 'about'), high: p(f.high, 'about'), last: p(last, 'money'), model: p(f.model, 'model'), weeks: p(f.folds, 'count') })
  }

  // Cambio frente al período anterior, con su explicación: ¿más ventas o ventas más grandes?, ¿qué producto?
  const before = ctx.prev && ctx.byPrev('all').get('all')
  if (all && before?.count >= 10 && before.revenue > 0) {
    const change = all.revenue / before.revenue - 1
    if (Math.abs(change) >= 0.05) {
      const byCount = (all.count - before.count) * (before.revenue / before.count)
      const byTicket = all.revenue - before.revenue - byCount
      const diff = [...new Set([...ctx.by('product').keys(), ...ctx.byPrev('product').keys()])]
        .map((k) => [k, (ctx.by('product').get(k)?.revenue ?? 0) - (ctx.byPrev('product').get(k)?.revenue ?? 0)])
        .sort((a, b) => (change > 0 ? b[1] - a[1] : a[1] - b[1]))[0]
      add(change > 0 ? 'up' : 'down', 'salesTime', 70 + Math.min(20, Math.abs(change) * 50), {
        pct: p(Math.abs(change), 'pct'), now: p(all.revenue, 'money'), before: p(before.revenue, 'money'),
        cause: p(Math.abs(byCount) >= Math.abs(byTicket) ? 'count' : 'ticket', 'cause'), product: p(diff?.[0] ?? '', 'product'), amount: p(Math.abs(diff?.[1] ?? 0), 'money'),
      })
    }
  }

  // Vender perdiendo es lo más urgente de todo.
  if (all) {
    const loss = [...ctx.by('product')].filter(([, a]) => a.costed > 0 && a.cost >= a.costed).sort((a, b) => b[1].cost - b[1].costed - (a[1].cost - a[1].costed))[0]
    if (loss) add('loss', 'marginProduct', 99, { product: p(loss[0], 'product'), amount: p(loss[1].cost - loss[1].costed, 'money') })
    const best = [...ctx.by('product')].filter(([, a]) => MEASURES.profit(a) > 0).sort((a, b) => MEASURES.profit(b[1]) - MEASURES.profit(a[1]))[0]
    if (best && ctx.by('product').size >= 3) add('bestProfit', 'profitProduct', 62, { product: p(best[0], 'product'), amount: p(MEASURES.profit(best[1]), 'money'), margin: p(MEASURES.margin(best[1]), 'pct') })
  }

  const wd = bestWeekday(ctx.halfYear())
  if (wd) add('weekday', 'weekday', 60 + Math.min(15, wd.lift * 20), { dow: p(wd.dow, 'dow'), pct: p(wd.lift, 'pct'), avg: p(wd.avg, 'about'), rest: p(wd.rest, 'about') })

  if (all?.count >= 50 && ctx.filters.hour === undefined) {
    const h = peakHours(ctx.by('hour'))
    if (h.share >= 0.33) add('peak', 'hours', 50, { from: p(h.from, 'hour'), to: p(h.to, 'hour'), pct: p(h.share, 'pct') })
  }

  const b = basket(ctx)
  const only = ctx.filters.product, pair = b.ok && b.pairs.find((x) => !only || x.a === only || x.b === only)
  if (pair) add('pair', 'pairs', 64, { a: p(pair.a, 'product'), b: p(pair.b, 'product'), pct: p(pair.confidence, 'pct'), n: p(pair.count, 'count') })

  if (ctx.prev) {
    const solid = movers(ctx.by('product'), ctx.byPrev('product')).filter((m) => m.solid)
    const up = solid.find((m) => m.now > m.before), down = solid.find((m) => m.now < m.before)
    if (up) add('rising', 'movers', 58, { product: p(up.key, 'product'), now: p(up.now, 'count'), before: p(up.before, 'count') })
    if (down) add('falling', 'movers', 66, { product: p(down.key, 'product'), now: p(down.now, 'count'), before: p(down.before, 'count') })
  }

  const idle = ctx.once('stopped', () => stopped(ctx.all, ctx.data.catalog, ctx.today))
  if (idle[0]) add('stopped', 'stopped', 56, { product: p(idle[0].key, 'product'), days: p(idle[0].idle, 'count'), n: p(idle.length, 'count') })

  const pa = pareto(ctx.by('product'))
  if (pa.of >= 8 && pa.n / pa.of <= 0.4) add('pareto', 'pareto', 45, { n: p(pa.n, 'count'), of: p(pa.of, 'count'), pct: p(pa.share, 'pct') })

  const an = ANALYSES.find((a) => a.id === 'anomalies')
  if (!an.needs(ctx)) {
    const recent = ctx.once('anom').days.find((d) => d.day >= addDays(ctx.today, -14))
    if (recent) add(recent.value > recent.usual ? 'dayHigh' : 'dayLow', 'anomalies', 68, { day: p(recent.day, 'dayLong'), value: p(recent.value, 'money'), usual: p(recent.usual, 'about') })
  }

  const first = defaultPanel(businessType)
  return out.map((i) => ({ ...i, score: i.score + (first.includes(i.analysis) ? 6 : 0) })).sort((a, c) => c.score - a.score)
}

