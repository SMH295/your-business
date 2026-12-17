import React from 'react'

// Se muestra en lugar de una función de pago cuando el plan actual no la incluye.
export default function UpgradeNotice({ feature, description, onGoToPlan, compact = false, plan = 'Pro' }) {
  if (compact) return (
    <button
      onClick={onGoToPlan}
      className="px-3 py-1.5 text-xs font-semibold text-primary bg-primary/10 hover:bg-primary/20 rounded-lg transition-colors"
    >
      ⭐ Disponible en {plan}
    </button>
  )

  return (
    <div className="rounded-2xl border border-primary/30 bg-primary/5 dark:bg-primary/10 p-6 text-center">
      <div className="text-3xl mb-2">⭐</div>
      <h3 className="text-base font-bold text-gray-900 dark:text-white">{feature} está disponible en {plan}</h3>
      {description && <p className="text-sm text-gray-500 dark:text-gray-400 mt-1 max-w-md mx-auto">{description}</p>}
      <button
        onClick={onGoToPlan}
        className="mt-4 px-5 py-2 bg-primary hover:bg-primary-dark text-white text-sm font-semibold rounded-lg transition-colors"
      >
        Ver planes
      </button>
    </div>
  )
}
