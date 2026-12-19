import React, { useCallback, useEffect, useRef, useState } from 'react'

// Pon en false para volver a la app normal
const MODO_GRABACION = false
import Auth from './components/Auth'
import Setup from './components/Setup'
import Sales from './components/Sales'
import Products from './components/Products'
import History from './components/History'
import Board from './components/Board'
import Settings from './components/Settings'
import AIAnalysis from './components/AIAnalysis'
import Calendar from './components/Calendar'
import Plan from './components/Plan'
import Cajas from './components/Cajas'
import Insights from './components/Insights'
import { LanguageProvider, useT } from './LanguageContext'
import { EntitlementsContext, DEFAULT_ENTS, can } from './EntitlementsContext'

// ─── Modo grabación: hook de paneo horizontal ────────────────────────────────
function usePanScroll(enabled) {
  const ref = useRef(null)

  useEffect(() => {
    if (!enabled) return
    const el = ref.current
    if (!el) return

    let startX = 0, startScroll = 0, dragging = false, moved = false

    const onDown = (e) => {
      startX = e.clientX
      startScroll = el.scrollLeft
      dragging = true
      moved = false
      el.style.cursor = 'grab'
    }

    const onMove = (e) => {
      if (!dragging) return
      const dx = e.clientX - startX
      if (!moved && Math.abs(dx) > 5) moved = true
      if (moved) {
        el.scrollLeft = startScroll - dx
        el.style.cursor = 'grabbing'
      }
    }

    const onUp = () => {
      dragging = false
      el.style.cursor = ''
    }

    // Atajos 1/2/3 para scroll suave a posiciones fijas
    const onKey = (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return
      if (e.key === '1') el.scrollTo({ left: 0, behavior: 'smooth' })
      if (e.key === '2') el.scrollTo({ left: (el.scrollWidth - el.clientWidth) / 2, behavior: 'smooth' })
      if (e.key === '3') el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' })
    }

    el.addEventListener('mousedown', onDown)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('keydown', onKey)
    return () => {
      el.removeEventListener('mousedown', onDown)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('keydown', onKey)
    }
  }, [enabled])

  return ref
}

// ─── Estilos de scrollbar inyectados vía DOM (evita <style> en JSX) ──────────
if (MODO_GRABACION) {
  const s = document.createElement('style')
  s.textContent = `
    .grabacion-scroll::-webkit-scrollbar { height: 10px; }
    .grabacion-scroll::-webkit-scrollbar-track { background: rgba(0,0,0,0.08); }
    .grabacion-scroll::-webkit-scrollbar-thumb { background: #10B981; border-radius: 999px; }
    .grabacion-scroll main,
    .grabacion-scroll main > *,
    .grabacion-scroll main > * > * { min-height: 0; }
  `
  document.head.appendChild(s)
}

function ConsentBanner({ onAccept, onReject }) {
  const { t } = useT()
  return (
    <div className="fixed bottom-0 left-0 right-0 z-50 bg-white dark:bg-gray-800 border-t-2 border-gray-200 dark:border-gray-600 shadow-xl">
      <div className="px-6 py-4 flex items-start gap-4">
        <div className="flex-1">
          <p className="text-sm font-semibold text-gray-900 dark:text-white mb-1">
            {t('consent.title')}
          </p>
          <p className="text-xs text-gray-500 dark:text-gray-400 leading-relaxed">
            {t('consent.desc')}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0 mt-0.5">
          <button
            onClick={onReject}
            className="px-3 py-1.5 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
          >
            {t('consent.reject')}
          </button>
          <button
            onClick={onAccept}
            className="px-4 py-1.5 bg-primary hover:bg-primary-dark text-white text-sm font-semibold rounded-md transition-colors"
          >
            {t('consent.accept')}
          </button>
        </div>
      </div>
    </div>
  )
}

const NAV_IDS = [
  { id: 'sales',    key: 'nav.sales',    icon: '🛒' },
  { id: 'products', key: 'nav.products', icon: '📦' },
  { id: 'history',  key: 'nav.history',  icon: '📋' },
  { id: 'board',    key: 'nav.board',    icon: '📌' },
  { id: 'cajas',    key: 'nav.cajas',    icon: '🏪', adminOnly: true },
  { id: 'insights', key: 'nav.insights', icon: '💡', adminOnly: true },
  { id: 'ai',       key: 'nav.ai',       icon: '✨' },
  { id: 'calendar', key: 'nav.calendar', icon: '📅' },
  { id: 'settings', key: 'nav.settings', icon: '⚙️' },
  { id: 'plan',     key: 'nav.plan',     icon: '⭐' },
]

const TIER_BADGE = { gratis: null, pro: 'Pro', negocios: 'Negocios', empresarial: '★' }

function AppInner() {
  const { t } = useT()
  const [authUser,    setAuthUser]    = useState(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [status,     setStatus]      = useState('loading')
  const [negocio,     setNegocio]     = useState(null)
  const [activeTab,   setActiveTab]   = useState('sales')
  const [darkMode,    setDarkMode]    = useState(() => localStorage.getItem('theme') === 'dark')
  const [consent,     setConsent]     = useState(undefined)
  const [ents,        setEnts]        = useState(DEFAULT_ENTS)
  const [device,      setDevice]      = useState({ is_admin: true, multi: false })
  const panRef = usePanScroll(MODO_GRABACION)

  const refreshEnts = useCallback(async (email) => {
    try {
      const result = await window.api.license.init(email)
      if (result) setEnts(result)
      setDevice(await window.api.device.get())
    } catch {}
  }, [])

  // Apply dark class to <html> whenever darkMode changes
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode)
    localStorage.setItem('theme', darkMode ? 'dark' : 'light')
  }, [darkMode])

  const signIn = useCallback(async (user) => {
    // Open the per-user database before doing anything else
    await window.api.db.switchUser(user.id, user.email)
    setDevice(await window.api.device.get()) // lo último que se sabe de esta caja, mientras responde el servidor
    setAuthUser(user)
    refreshEnts(user.email)
  }, [refreshEnts])

  async function signOutUser() {
    // Close user DB on logout so no data leaks to the next session
    await window.api.db.closeUser().catch(() => {})
    await window.api.auth.logout().catch(() => {})
    setAuthUser(null)
    setEnts(DEFAULT_ENTS)
  }

  // Restore the saved session on startup
  useEffect(() => {
    window.api.auth.restore()
      .then(r => (r.ok ? signIn(r.user) : null))
      .catch(() => {})
      .finally(() => setAuthLoading(false))
  }, [signIn])

  // Load consent once app is fully ready
  useEffect(() => {
    if (status !== 'ready') return
    if (!window.api?.telemetry) { setConsent(null); return }
    window.api.telemetry.getConsent()
      .then(c => setConsent(c))
      .catch(() => setConsent(null))
  }, [status])

  async function handleConsent(accepted) {
    await window.api.telemetry.setConsent(accepted)
    setConsent(accepted)
  }

  // Load negocio once authenticated
  useEffect(() => {
    if (!authUser) return
    setStatus('loading')
    window.api.negocio.get().then((n) => {
      if (n) { setNegocio(n); setStatus('ready') }
      else setStatus('setup')
    })
  }, [authUser])

  if (authLoading) return (
    <div className="flex items-center justify-center h-full bg-gray-50 dark:bg-gray-900">
      <p className="text-gray-400 text-sm">Iniciando...</p>
    </div>
  )

  if (!authUser) return (
    <Auth onAuth={signIn} />
  )

  if (status === 'loading') return (
    <div className="flex items-center justify-center h-full bg-gray-50 dark:bg-gray-900">
      <p className="text-gray-400 text-sm">Cargando...</p>
    </div>
  )

  if (status === 'setup') return (
    <Setup onComplete={(n) => { setNegocio(n); setStatus('ready') }} />
  )

  const entCtx = { ents, can: (f) => can(ents, f), refreshEnts: () => refreshEnts(authUser?.email) }
  const tierBadge = TIER_BADGE[ents.tier]

  return (
    <EntitlementsContext.Provider value={entCtx}>
      {/* Outer scroll container — solo activo en modo grabación */}
      <div
        ref={panRef}
        className={MODO_GRABACION ? 'grabacion-scroll' : ''}
        style={MODO_GRABACION
          ? { width: '100vw', height: '100vh', overflowX: 'auto', overflowY: 'hidden' }
          : { width: '100%', height: '100%' }}
      >
        {/* Inner app layout — min-width fijo en modo grabación */}
        <div
          className="flex h-full bg-gray-50 dark:bg-gray-900 overflow-hidden"
          style={MODO_GRABACION ? { minWidth: '1280px', height: '100vh' } : undefined}
        >
        {/* Sidebar */}
        <aside className="w-52 flex-shrink-0 bg-white dark:bg-gray-800 border-r border-gray-200 dark:border-gray-700 flex flex-col">
          <div className="px-5 py-5 border-b border-gray-100 dark:border-gray-700">
            <p className="text-xs font-medium text-gray-400 uppercase tracking-wide">{t('app.yourbiz')}</p>
            <p className="text-sm font-semibold text-gray-900 dark:text-white mt-0.5 truncate">{negocio?.nombre}</p>
            {device.multi && <p className="text-xs text-gray-400 truncate">🏪 {device.name}</p>}
          </div>
          <nav className="flex-1 p-3 space-y-1">
            {NAV_IDS.filter((item) => !item.adminOnly || device.is_admin).map((item) => (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-md text-sm font-medium transition-colors text-left ${
                  activeTab === item.id
                    ? 'bg-primary-light text-primary dark:bg-primary/20'
                    : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
                }`}
              >
                <span>{item.icon}</span>
                <span className="flex-1">{t(item.key)}</span>
                {item.id === 'plan' && tierBadge && (
                  <span className="text-xs font-bold bg-yellow-400 text-yellow-900 rounded px-1">{tierBadge}</span>
                )}
              </button>
            ))}
          </nav>
          <div className="p-4 border-t border-gray-100 dark:border-gray-700 space-y-2">
            {ents.tier === 'gratis' && (
              <button
                onClick={() => setActiveTab('plan')}
                className="w-full text-xs font-semibold text-primary bg-primary/10 hover:bg-primary/20 transition-colors rounded-md py-1.5 px-2"
              >
                ⭐ Mejorar plan
              </button>
            )}
            <button
              onClick={signOutUser}
              className="w-full text-xs text-gray-400 hover:text-red-500 transition-colors text-center py-1"
            >
              {t('app.logout')}
            </button>
            <p className="text-xs text-gray-400 text-center">{t('app.version')}</p>
          </div>
        </aside>

        {/* Main content */}
        <main className="flex-1 flex flex-col overflow-hidden">
          {activeTab === 'sales'    && <Sales />}
          {activeTab === 'products' && <Products onGoToPlan={() => setActiveTab('plan')} readOnly={device.multi && !device.is_admin} />}
          {activeTab === 'history'  && <History />}
          {activeTab === 'board'    && <Board />}
          {activeTab === 'cajas'    && <Cajas onGoToPlan={() => setActiveTab('plan')} />}
          {activeTab === 'insights' && <Insights negocio={negocio} onGoTo={setActiveTab} />}
          {activeTab === 'ai'       && <AIAnalysis negocio={negocio} onGoToPlan={() => setActiveTab('plan')} />}
          {activeTab === 'calendar' && <Calendar negocio={negocio} onGoToPlan={() => setActiveTab('plan')} />}
          {activeTab === 'settings' && (
            <Settings
              negocio={negocio}
              onNegocioUpdate={(n) => setNegocio(n)}
              onGoToPlan={() => setActiveTab('plan')}
              userEmail={authUser?.email}
              onEmailChange={(user) => { setAuthUser(user); refreshEnts(user.email) }}
              darkMode={darkMode}
              onToggleDark={() => setDarkMode(v => !v)}
            />
          )}
          {activeTab === 'plan' && (
            <Plan
              userEmail={authUser?.email}
              onActivated={() => refreshEnts(authUser?.email)}
            />
          )}
        </main>

          {consent === null && (
            <ConsentBanner
              onAccept={() => handleConsent(true)}
              onReject={() => handleConsent(false)}
            />
          )}
        </div>{/* /inner app layout */}
      </div>{/* /outer scroll container */}
    </EntitlementsContext.Provider>
  )
}

export default function App() {
  return (
    <LanguageProvider>
      <AppInner />
    </LanguageProvider>
  )
}
