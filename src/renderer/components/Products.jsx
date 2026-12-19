import React, { useEffect, useRef, useState } from 'react'
import Button from './ui/Button'
import Modal from './ui/Modal'
import EmptyState from './ui/EmptyState'
import ConfirmDialog from './ui/ConfirmDialog'
import ProductImage, { shrinkImage } from './ProductImage'
import { useEntitlements, FREE_PRODUCT_WARNING, FREE_PRODUCT_HARD } from '../EntitlementsContext'

function fmt(n) {
  return Number(n).toLocaleString('es-CO')
}

function parsePrecio(str) {
  str = String(str).trim().replace(/[^\d.,]/g, '')
  if (!str) return NaN
  if (str.includes(',')) {
    return parseFloat(str.replace(/\./g, '').replace(',', '.'))
  }
  const parts = str.split('.')
  if (parts.length === 1) return parseFloat(str)
  const lastPart = parts[parts.length - 1]
  if (lastPart.length === 3) return parseFloat(parts.join(''))
  return parseFloat(str)
}

const inputClass = 'w-full border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent'
const labelClass = 'block text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1'

function ProductModal({ product, categories, onSave, onClose }) {
  const [nombre, setNombre] = useState(product?.nombre || '')
  const [precio, setPrecio] = useState(product?.precio != null ? String(product.precio) : '')
  const [costo, setCosto] = useState(product?.costo != null ? String(product.costo).replace('.', ',') : '')
  const [categoria, setCategoria] = useState(product?.categoria || '')
  const [imagen, setImagen] = useState(undefined) // sin definir = no cambió, null = quitada, texto = nueva
  const [errors, setErrors] = useState({})
  const fileRef = useRef(null)
  const hasImage = imagen || (imagen === undefined && product?.imagen)

  async function pickImage(e) {
    const file = e.target.files[0]
    e.target.value = ''
    if (!file) return
    try { setImagen(await shrinkImage(file)); setErrors((x) => ({ ...x, imagen: undefined })) }
    catch { setErrors((x) => ({ ...x, imagen: 'No se pudo abrir esa imagen. Prueba con una JPG o PNG.' })) }
  }

  function validate() {
    const e = {}
    if (nombre.trim().length < 2) e.nombre = 'Mínimo 2 caracteres'
    const p = parsePrecio(precio)
    if (isNaN(p) || p <= 0) e.precio = 'Ingresa un número válido mayor a 0 (ej: 22.000 o 22,50)'
    if (costo.trim() && isNaN(parsePrecio(costo))) e.costo = 'Ingresa un número válido o déjalo vacío'
    return e
  }

  function handleSubmit(e) {
    e.preventDefault()
    const e2 = validate()
    if (Object.keys(e2).length) { setErrors(e2); return }
    onSave({
      nombre: nombre.trim(), precio: parsePrecio(precio),
      costo: costo.trim() ? parsePrecio(costo) : null, categoria: categoria.trim(), imagen,
    })
  }

  return (
    <Modal title={product ? 'Editar producto' : 'Agregar producto'} onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="flex items-center gap-4">
          <ProductImage key={imagen === null ? 'none' : 'img'} id={imagen === null ? null : product?.imagen} data={imagen} className="w-20 h-20 rounded-lg text-3xl" />
          <div>
            <input ref={fileRef} type="file" accept="image/*" onChange={pickImage} className="hidden" aria-label="Imagen del producto" />
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" type="button" onClick={() => fileRef.current.click()}>{hasImage ? 'Cambiar imagen' : 'Agregar imagen'}</Button>
              {hasImage && <button type="button" onClick={() => setImagen(null)} className="text-xs font-medium text-danger px-2">Quitar</button>}
            </div>
            <p className="text-xs text-gray-400 mt-1.5">Opcional. Se recorta en cuadrado.</p>
            {errors.imagen && <p className="text-xs text-danger mt-1">{errors.imagen}</p>}
          </div>
        </div>
        <div>
          <label className={labelClass}>Nombre</label>
          <input
            type="text"
            value={nombre}
            onChange={(e) => setNombre(e.target.value)}
            placeholder="Ej: Hamburguesa clásica"
            className={inputClass}
          />
          {errors.nombre && <p className="text-xs text-danger mt-1">{errors.nombre}</p>}
        </div>
        <div>
          <label className={labelClass}>Precio</label>
          <input
            type="text"
            inputMode="decimal"
            value={precio}
            onChange={(e) => setPrecio(e.target.value)}
            placeholder="Ej: 22.000 o 22,50"
            className={inputClass}
          />
          {errors.precio && <p className="text-xs text-danger mt-1">{errors.precio}</p>}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="p-costo" className={labelClass}>Costo (opcional)</label>
            <input id="p-costo" type="text" inputMode="decimal" value={costo} onChange={(e) => setCosto(e.target.value)} placeholder="Lo que te cuesta a ti" className={inputClass} />
            {errors.costo && <p className="text-xs text-danger mt-1">{errors.costo}</p>}
          </div>
          <div>
            <label htmlFor="p-cat" className={labelClass}>Categoría (opcional)</label>
            <input id="p-cat" type="text" list="p-cats" maxLength={40} value={categoria} onChange={(e) => setCategoria(e.target.value)} placeholder="Ej: Bebidas" className={inputClass} />
            <datalist id="p-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist>
          </div>
        </div>
        <p className="text-xs text-gray-400">El costo sirve para calcular tu ganancia en Inteligencia (plan Negocios). Solo lo ves tú, no los clientes.</p>
        <div className="flex justify-end gap-3 pt-2">
          <Button variant="secondary" type="button" onClick={onClose}>Cancelar</Button>
          <Button variant="primary" type="submit">Guardar</Button>
        </div>
      </form>
    </Modal>
  )
}

function PaywallModal({ onClose, onGoToPlan }) {
  useEffect(() => {
    window.api?.telemetry?.track('paywall_shown', { trigger: 'product_limit', tier: 'gratis' })
  }, [])
  return (
    <Modal title="Límite de productos alcanzado" onClose={() => {
      window.api?.telemetry?.track('paywall_dismissed', { trigger: 'product_limit' })
      onClose()
    }}>
      <div className="text-center space-y-4 py-2">
        <p className="text-4xl">📦</p>
        <div>
          <p className="font-semibold text-gray-900 dark:text-white">
            El plan Gratis permite hasta {FREE_PRODUCT_HARD} productos
          </p>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            Actualiza a Pro para agregar productos ilimitados y desbloquear exportaciones y Análisis IA.
          </p>
        </div>
        <div className="flex gap-3 justify-center pt-2">
          <Button variant="secondary" onClick={() => {
            window.api?.telemetry?.track('paywall_dismissed', { trigger: 'product_limit' })
            onClose()
          }}>
            Ahora no
          </Button>
          <Button variant="primary" onClick={() => {
            window.api?.telemetry?.track('paywall_cta_clicked', { trigger: 'product_limit', tier: 'pro' })
            onGoToPlan()
            onClose()
          }}>
            ⭐ Ver planes
          </Button>
        </div>
      </div>
    </Modal>
  )
}

// readOnly: cajas de una cuenta Negocios que no son la administradora (el catálogo lo maneja ella).
export default function Products({ onGoToPlan, readOnly = false }) {
  const { ents, can } = useEntitlements()
  const [productos, setProductos] = useState([])
  const [loading, setLoading] = useState(true)
  const [modal, setModal] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const [busqueda, setBusqueda] = useState('')
  const [showPaywall, setShowPaywall] = useState(false)
  const [cloudError, setCloudError] = useState('')

  const productosFiltrados = busqueda.trim()
    ? productos.filter(p => p.nombre.toLowerCase().includes(busqueda.toLowerCase()))
    : productos

  const unlimited = can('unlimited_products')
  const count = productos.length
  const atWarning = !unlimited && count >= FREE_PRODUCT_WARNING && count < FREE_PRODUCT_HARD
  const atLimit   = !unlimited && count >= FREE_PRODUCT_HARD

  async function loadProductos() {
    const list = await window.api.productos.getAll()
    setProductos(list)
    setLoading(false)
  }

  useEffect(() => { loadProductos() }, [])

  function handleAddClick() {
    if (atLimit) {
      setShowPaywall(true)
      return
    }
    setModal('add')
  }

  async function handleSave(data) {
    if (modal === 'add') {
      const result = await window.api.productos.create(data)
      if (result?.__error && result.__error !== 'product_limit_reached') { setModal(null); setCloudError(result.__error); return }
      if (result?.__error === 'product_limit_reached') {
        setModal(null)
        setShowPaywall(true)
        return
      }
      window.api.telemetry.track('product_created', {})
    } else {
      const result = await window.api.productos.update({ id: modal.id, ...data })
      if (result?.__error) { setModal(null); setCloudError(result.__error); return }
      window.api.telemetry.track('product_edited', {})
    }
    setModal(null)
    loadProductos()
  }

  async function handleDelete() {
    const result = await window.api.productos.delete({ id: confirm.id })
    if (result?.__error) { setConfirm(null); setCloudError(result.__error); return }
    window.api.telemetry.track('product_deleted', {})
    setConfirm(null)
    loadProductos()
  }

  if (loading) return <div className="flex-1 flex items-center justify-center text-gray-400 text-sm">Cargando...</div>

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-semibold text-gray-900 dark:text-white">Productos</h1>
            {!unlimited && (
              <p className={`text-xs mt-0.5 ${atLimit ? 'text-red-500 font-semibold' : atWarning ? 'text-yellow-600 dark:text-yellow-400 font-medium' : 'text-gray-400'}`}>
                {count} / {FREE_PRODUCT_HARD} productos{atLimit ? ' — límite alcanzado' : ''}
              </p>
            )}
          </div>
          {!readOnly && <Button variant="primary" onClick={handleAddClick}>+ Agregar producto</Button>}
        </div>

        {readOnly && (
          <p className="text-xs text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-gray-700/50 rounded-lg px-4 py-2.5">
            🏪 Los productos y precios los maneja la caja administradora. Aquí se actualizan solos.
          </p>
        )}
        {cloudError && (
          <p className="text-xs text-red-600 bg-red-50 dark:bg-red-900/20 rounded-lg px-4 py-2.5">
            {cloudError === 'network'
              ? 'Sin internet: con el plan Negocios los productos se cambian en línea, para que todas las cajas tengan los mismos.'
              : `No se pudo guardar el cambio (${cloudError}).`}
          </p>
        )}

        {atWarning && (
          <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-700 rounded-lg px-4 py-2.5 flex items-center justify-between gap-3">
            <p className="text-xs text-yellow-800 dark:text-yellow-200 font-medium">
              ⚠️ Te quedan {FREE_PRODUCT_HARD - count} producto{FREE_PRODUCT_HARD - count !== 1 ? 's' : ''} antes de alcanzar el límite del plan Gratis.
            </p>
            <button
              onClick={() => {
                window.api?.telemetry?.track('paywall_cta_clicked', { trigger: 'product_warning', tier: 'pro' })
                onGoToPlan?.()
              }}
              className="text-xs font-bold text-yellow-700 dark:text-yellow-300 whitespace-nowrap hover:underline"
            >
              Ver planes →
            </button>
          </div>
        )}

        <input
          type="text"
          value={busqueda}
          onChange={e => setBusqueda(e.target.value)}
          placeholder="Buscar producto..."
          className="w-full border border-gray-300 dark:border-gray-600 dark:bg-gray-700 dark:text-white dark:placeholder-gray-400 rounded-md px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent"
        />
      </div>

      <div className="flex-1 overflow-y-auto p-6 bg-gray-50 dark:bg-gray-900">
        {productos.length === 0 ? (
          <EmptyState icon="📦" message="Aún no tienes productos. ¡Agrega tu primero!" />
        ) : productosFiltrados.length === 0 ? (
          <p className="text-sm text-gray-400 text-center mt-10">No se encontraron productos.</p>
        ) : (
          <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden shadow-sm">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-gray-700 border-b border-gray-200 dark:border-gray-600">
                <tr>
                  <th className="text-left px-4 py-3 font-medium text-gray-500 dark:text-gray-400 uppercase text-xs tracking-wide">Nombre</th>
                  <th className="text-left px-4 py-3 font-medium text-gray-500 dark:text-gray-400 uppercase text-xs tracking-wide">Categoría</th>
                  <th className="text-right px-4 py-3 font-medium text-gray-500 dark:text-gray-400 uppercase text-xs tracking-wide">Precio</th>
                  {!readOnly && <th className="text-right px-4 py-3 font-medium text-gray-500 dark:text-gray-400 uppercase text-xs tracking-wide">Costo</th>}
                  {!readOnly && <th className="text-right px-4 py-3 font-medium text-gray-500 dark:text-gray-400 uppercase text-xs tracking-wide">Acciones</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                {productosFiltrados.map((p) => (
                  <tr key={p.id} className="hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors">
                    <td className="px-4 py-2 font-medium text-gray-900 dark:text-white">
                      <div className="flex items-center gap-3"><ProductImage id={p.imagen} />{p.nombre}</div>
                    </td>
                    <td className="px-4 py-3 text-gray-500 dark:text-gray-400">{p.categoria || '—'}</td>
                    <td className="px-4 py-3 text-right text-gray-700 dark:text-gray-300">{fmt(p.precio)}</td>
                    {!readOnly && <td className="px-4 py-3 text-right text-gray-500 dark:text-gray-400">{p.costo != null ? fmt(p.costo) : '—'}</td>}
                    {!readOnly && <td className="px-4 py-3 text-right">
                      <div className="flex justify-end gap-2">
                        <button
                          onClick={() => setModal(p)}
                          className="text-xs font-medium text-primary hover:text-primary-dark transition-colors px-2 py-1 rounded"
                        >
                          Editar
                        </button>
                        <button
                          onClick={() => setConfirm(p)}
                          className="text-xs font-medium text-danger hover:text-danger-dark transition-colors px-2 py-1 rounded"
                        >
                          Eliminar
                        </button>
                      </div>
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {modal && (
        <ProductModal
          product={modal === 'add' ? null : modal}
          categories={[...new Set(productos.map((p) => p.categoria).filter(Boolean))].sort()}
          onSave={handleSave}
          onClose={() => setModal(null)}
        />
      )}

      {confirm && (
        <ConfirmDialog
          message={`¿Eliminar "${confirm.nombre}"? Esta acción no se puede deshacer.`}
          onConfirm={handleDelete}
          onCancel={() => setConfirm(null)}
        />
      )}

      {showPaywall && (
        <PaywallModal
          onClose={() => setShowPaywall(false)}
          onGoToPlan={() => onGoToPlan?.()}
        />
      )}
    </div>
  )
}
