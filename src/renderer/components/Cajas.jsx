import React, { useCallback, useEffect, useState } from 'react'
import Button from './ui/Button'
import Modal from './ui/Modal'
import ConfirmDialog from './ui/ConfirmDialog'
import EmptyState from './ui/EmptyState'
import UpgradeNotice from './ui/UpgradeNotice'
import { useT } from '../LanguageContext'
import { useEntitlements } from '../EntitlementsContext'
import { parseDbTime } from '../dates'

const fmt = (n) => Number(n).toLocaleString('es-CO')
// Límite de un día local, en el formato UTC que usa la base de datos ("YYYY-MM-DD HH:MM:SS").
const dbUtc = (d) => d.toISOString().replace('T', ' ').slice(0, 19)
const dayStart = (offset) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + offset); return d }
const PERIODS = { today: [0, 1], yesterday: [-1, 0], week: [-6, 1] }
const items = (detalle) => { try { return JSON.parse(detalle) || [] } catch { return [] } }

function ago(ms, t) {
  const min = Math.floor((Date.now() - ms) / 60000)
  if (min < 2) return t('cajas.online')
  if (min < 60) return t('cajas.minAgo').replace('{n}', min)
  if (min < 1440) return t('cajas.hoursAgo').replace('{n}', Math.floor(min / 60))
  return new Date(ms).toLocaleDateString()
}

function NameModal({ title, initial, onSave, onClose }) {
  const { t } = useT()
  const [name, setName] = useState(initial || '')
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSave(name.trim()) }} className="space-y-4">
        <input
          autoFocus
          value={name}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('cajas.namePlaceholder')}
          className="w-full border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
        />
        <div className="flex justify-end gap-3">
          <Button variant="secondary" type="button" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" disabled={!name.trim()}>{t('common.save')}</Button>
        </div>
      </form>
    </Modal>
  )
}

const Card = ({ title, right, children }) => (
  <section className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm">
    <div className="px-5 py-3 border-b border-gray-100 dark:border-gray-700 flex items-center justify-between gap-3">
      <h2 className="text-sm font-semibold text-gray-900 dark:text-white">{title}</h2>
      {right}
    </div>
    <div className="p-5">{children}</div>
  </section>
)

export default function Cajas({ onGoToPlan }) {
  const { t } = useT()
  const { can } = useEntitlements()
  const [devices, setDevices] = useState(null)
  const [period, setPeriod] = useState('today')
  const [summary, setSummary] = useState(null)
  const [board, setBoard] = useState([])
  const [error, setError] = useState('')
  const [naming, setNaming] = useState(null) // { device, approve }
  const [removing, setRemoving] = useState(null)

  const allowed = can('multi_device')

  const loadDevices = useCallback(async () => {
    const r = await window.api.cajas.list()
    if (r.ok) { setDevices(r.devices); setError('') } else setError(r.error)
  }, [])
  const loadBoard = useCallback(async () => {
    const r = await window.api.cajas.board()
    if (r.ok) setBoard(r.orders)
  }, [])
  const loadSummary = useCallback(async () => {
    const [from, to] = PERIODS[period]
    const r = await window.api.cajas.summary(dbUtc(dayStart(from)), dbUtc(dayStart(to)))
    if (r.ok) setSummary(r)
  }, [period])

  useEffect(() => { if (allowed) loadSummary() }, [allowed, loadSummary])
  // Cajas y pedidos casi en vivo: cada 10 s, solo mientras esta pestaña está abierta.
  useEffect(() => {
    if (!allowed) return
    const tick = () => { loadDevices(); loadBoard() }
    tick()
    const id = setInterval(tick, 10_000)
    return () => clearInterval(id)
  }, [allowed, loadDevices, loadBoard])

  if (!allowed) return (
    <div className="flex-1 overflow-y-auto p-6">
      <UpgradeNotice plan="Negocios" feature={t('cajas.title')} description={t('cajas.upsell')} onGoToPlan={onGoToPlan} />
    </div>
  )

  const nameOf = (id) => devices?.find((d) => d.id === id)?.name ?? t('cajas.removedCaja')
  const pending = devices?.filter((d) => d.status === 'pending') ?? []
  const active = devices?.filter((d) => d.status === 'active') ?? []
  const totals = summary?.byDevice ?? []
  const grand = totals.reduce((a, d) => ({ total: a.total + d.total, count: a.count + d.count }), { total: 0, count: 0 })

  async function act(promise) {
    const r = await promise
    if (!r.ok) setError(r.error)
    setNaming(null); setRemoving(null)
    loadDevices()
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
        <h1 className="text-xl font-semibold text-gray-900 dark:text-white">{t('cajas.title')}</h1>
        <p className="text-xs text-gray-400 mt-0.5">{t('cajas.subtitle')}</p>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-6 bg-gray-50 dark:bg-gray-900">
        {error && (
          <p className="text-sm text-red-600 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg px-4 py-2">
            {error === 'network' ? t('cajas.offline') : `${t('common.error')}: ${error}`}
          </p>
        )}

        {pending.map((d) => (
          <div key={d.id} className="flex items-center justify-between gap-4 rounded-xl border-2 border-yellow-300 bg-yellow-50 dark:bg-yellow-900/20 dark:border-yellow-600 px-5 py-4">
            <div>
              <p className="font-semibold text-yellow-900 dark:text-yellow-100">🔔 {t('cajas.pendingTitle')}</p>
              <p className="text-xs text-yellow-800 dark:text-yellow-200 mt-0.5">
                {t('cajas.pendingDesc')} · {new Date(d.created_at).toLocaleString()}
              </p>
            </div>
            <div className="flex gap-2 shrink-0">
              <Button variant="secondary" size="sm" onClick={() => setRemoving(d)}>{t('cajas.reject')}</Button>
              <Button size="sm" onClick={() => setNaming({ device: d, approve: true })}>{t('cajas.approve')}</Button>
            </div>
          </div>
        ))}

        <Card
          title={t('cajas.sales')}
          right={
            <div className="flex gap-1">
              {Object.keys(PERIODS).map((p) => (
                <button key={p} onClick={() => setPeriod(p)}
                  className={`px-2.5 py-1 text-xs rounded-md font-medium ${period === p ? 'bg-primary text-white' : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700'}`}>
                  {t(`cajas.${p}`)}
                </button>
              ))}
            </div>
          }
        >
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-lg bg-primary/10 p-4">
              <p className="text-xs font-medium text-primary uppercase tracking-wide">{t('cajas.business')}</p>
              <p className="text-2xl font-bold text-gray-900 dark:text-white mt-1">${fmt(grand.total)}</p>
              <p className="text-xs text-gray-500">{grand.count} {t('cajas.salesCount')}</p>
            </div>
            {active.map((d) => {
              const s = totals.find((x) => x.device_id === d.id) ?? { total: 0, count: 0 }
              return (
                <div key={d.id} className="rounded-lg border border-gray-200 dark:border-gray-700 p-4">
                  <p className="text-xs font-medium text-gray-500 uppercase tracking-wide truncate">{d.name}</p>
                  <p className="text-xl font-bold text-gray-900 dark:text-white mt-1">${fmt(s.total)}</p>
                  <p className="text-xs text-gray-500">{s.count} {t('cajas.salesCount')}</p>
                </div>
              )
            })}
          </div>
        </Card>

        <Card title={`${t('cajas.liveOrders')} (${board.length})`} right={<span className="text-xs text-gray-400">{t('cajas.autoRefresh')}</span>}>
          {board.length === 0 ? (
            <EmptyState icon="📌" message={t('cajas.noOrders')} />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {board.map((o) => (
                <div key={`${o.device_id}-${o.local_id}`} className="rounded-lg border border-yellow-200 bg-yellow-50 dark:bg-yellow-900/10 dark:border-yellow-800 p-3">
                  <div className="flex justify-between text-xs text-gray-500 mb-1">
                    <span className="font-semibold text-gray-700 dark:text-gray-200">{nameOf(o.device_id)} · #{o.numero_orden ?? '—'}</span>
                    <span>{parseDbTime(o.creado_en).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                  </div>
                  {items(o.detalle).map((it, i) => (
                    <p key={i} className="text-xs text-gray-800 dark:text-gray-200"><b>{it.cantidad}×</b> {it.nombre}</p>
                  ))}
                  {o.nota && <p className="text-xs italic text-gray-600 dark:text-gray-400 mt-1">“{o.nota}”</p>}
                  {o.total != null && <p className="text-xs font-semibold text-right mt-1">${fmt(o.total)}</p>}
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card title={t('cajas.list')}>
          {!devices ? <p className="text-sm text-gray-400">{t('common.loading')}</p> : (
            <ul className="divide-y divide-gray-100 dark:divide-gray-700">
              {active.map((d) => (
                <li key={d.id} className="py-3 flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-gray-900 dark:text-white">
                      {d.name}
                      {d.is_admin && <span className="ml-2 text-[10px] font-bold uppercase bg-primary/10 text-primary rounded px-1.5 py-0.5">{t('cajas.admin')}</span>}
                      {d.current && <span className="ml-2 text-xs text-gray-400">({t('cajas.thisOne')})</span>}
                    </p>
                    <p className="text-xs text-gray-400">{d.current ? t('cajas.online') : ago(d.last_seen, t)}</p>
                  </div>
                  <div className="flex gap-2">
                    <button onClick={() => setNaming({ device: d })} className="text-xs font-medium text-primary px-2 py-1">{t('cajas.rename')}</button>
                    {!d.is_admin && <button onClick={() => setRemoving(d)} className="text-xs font-medium text-danger px-2 py-1">{t('cajas.remove')}</button>}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-gray-400 mt-3">{t('cajas.howToAdd')}</p>
        </Card>
      </div>

      {naming && (
        <NameModal
          title={naming.approve ? t('cajas.approveTitle') : t('cajas.rename')}
          initial={naming.approve ? '' : naming.device.name}
          onClose={() => setNaming(null)}
          onSave={(name) => act(naming.approve ? window.api.cajas.approve(naming.device.id, name) : window.api.cajas.rename(naming.device.id, name))}
        />
      )}
      {removing && (
        <ConfirmDialog
          message={t('cajas.removeConfirm').replace('{name}', removing.name)}
          onConfirm={() => act(window.api.cajas.remove(removing.id))}
          onCancel={() => setRemoving(null)}
        />
      )}
    </div>
  )
}
