import React, { useEffect, useState } from 'react'

const SIZE = 320
const MAX_CHARS = 82000 // 60 KB en base64; el mismo límite que el servidor
const cache = new Map()

// Recorta al centro en cuadrado, reduce y comprime la imagen elegida.
export async function shrinkImage(file) {
  const bmp = await createImageBitmap(file)
  const side = Math.min(bmp.width, bmp.height)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = Math.min(SIZE, side)
  canvas.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height)
  bmp.close()
  for (const q of [0.82, 0.65, 0.45, 0.25]) {
    const data = canvas.toDataURL('image/webp', q)
    if (data.length <= MAX_CHARS) return data
  }
  throw new Error('too_big')
}

// id: la imagen guardada del producto. data: una recién elegida, todavía sin guardar.
export default function ProductImage({ id, data, className = 'w-10 h-10 rounded-md' }) {
  const [loaded, setLoaded] = useState(null)
  useEffect(() => {
    if (data || !id || cache.has(id)) return
    let live = true
    window.api.productos.image(id).then((d) => { if (d) cache.set(id, d); if (live) setLoaded(d) }).catch(() => {})
    return () => { live = false }
  }, [id, data])
  const src = data || (id && (cache.get(id) ?? loaded))
  if (src) return <img src={src} alt="" className={`${className} object-cover shrink-0`} />
  return <div className={`${className} shrink-0 bg-gray-100 dark:bg-gray-700 flex items-center justify-center text-gray-400`} aria-hidden="true">📦</div>
}
