import React, { useState } from 'react'

const ERROR_MSGS = {
  email_in_use:        'Este correo ya está registrado.',
  invalid_credentials: 'Correo o contraseña incorrectos.',
  weak_password:       'La contraseña debe tener mínimo 8 caracteres.',
  invalid_email:       'El correo ingresado no es válido.',
  device_mismatch:     'Esta cuenta ya está activa en otro computador. Para usar varias cajas con una cuenta necesitas el plan Negocios.',
  device_pending:      'Esta caja está esperando que el administrador la apruebe. Pídele que abra la pestaña "Cajas" en su computador y vuelve a intentarlo.',
  device_removed:      'Esta caja fue desactivada por el administrador del negocio.',
  plan_required:       'El plan Negocios de esta cuenta no está activo. Solo la caja administradora puede entrar.',
  too_many_attempts:   'Demasiados intentos. Espera 15 minutos e inténtalo de nuevo.',
  network:             'Sin conexión a internet. Revisa tu red.',
  invalid_code:        'El código no es correcto o ya venció. Pide uno nuevo.',
  email_failed:        'No pudimos enviar el correo. Inténtalo en un momento.',
}

function EyeIcon({ open }) {
  return open ? (
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/>
      <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/>
      <line x1="1" y1="1" x2="23" y2="23"/>
    </svg>
  ) : (
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
      <circle cx="12" cy="12" r="3"/>
    </svg>
  )
}

export default function Auth({ onAuth }) {
  const [mode,     setMode]     = useState('login') // 'login' | 'register' | 'forgot' | 'reset'
  const [code,     setCode]     = useState('')
  const [notice,   setNotice]   = useState('')
  const [email,    setEmail]    = useState('')
  const [password, setPassword] = useState('')
  const [showPass, setShowPass] = useState(false)
  const [error,    setError]    = useState('')
  const [loading,  setLoading]  = useState(false)

  function switchMode(m) { setMode(m); setError(''); setNotice(''); setCode(''); setPassword('') }

  async function handleSubmit(e) {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      if (mode === 'forgot') {
        const r = await window.api.auth.resetRequest(email.trim())
        if (r.ok) { switchMode('reset'); setNotice('Si el correo tiene cuenta, te enviamos un código de 6 dígitos. Revisa también la carpeta de spam.') }
        else setError(ERROR_MSGS[r.error] || 'Ocurrió un error. Inténtalo de nuevo.')
        return
      }
      if (mode === 'reset') {
        const r = await window.api.auth.resetConfirm(email.trim(), code.trim(), password)
        if (r.ok) { switchMode('login'); setNotice('Listo. Ya puedes iniciar sesión con tu contraseña nueva.') }
        else setError(ERROR_MSGS[r.error] || 'Ocurrió un error. Inténtalo de nuevo.')
        return
      }
      const fn = mode === 'register' ? window.api.auth.register : window.api.auth.login
      const r = await fn(email.trim(), password)
      if (r.ok) onAuth(r.user)
      else setError(ERROR_MSGS[r.error] || 'Ocurrió un error. Inténtalo de nuevo.')
    } catch {
      setError('Ocurrió un error. Inténtalo de nuevo.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex items-center justify-center h-full bg-gray-50 dark:bg-gray-900">
      <div className="bg-white rounded-2xl shadow-lg border border-gray-200 p-8 w-full max-w-sm">

        {/* Logo */}
        <div className="text-center mb-7">
          <div className="w-16 h-16 bg-primary rounded-2xl flex items-center justify-center mx-auto mb-3 shadow-md">
            <span className="text-white text-xl font-black">YB</span>
          </div>
          <h1 className="text-xl font-bold text-gray-900">Your Business</h1>
          <p className="text-sm text-gray-400 mt-0.5">
            {{ login: 'Inicia sesión en tu cuenta', register: 'Crea tu cuenta gratis', forgot: 'Recupera tu contraseña', reset: 'Crea una contraseña nueva' }[mode]}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Email */}
          <div>
            <label className="block text-xs font-medium text-gray-500 uppercase tracking-wide mb-1">
              Correo electrónico
            </label>
            <input
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="tucorreo@ejemplo.com"
              required
              autoFocus
              readOnly={mode === 'reset'}
              className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent"
            />
          </div>

          {mode === 'reset' && (
            <div>
              <label className="block text-xs font-medium text-gray-500 uppercase tracking-wide mb-1">
                Código del correo
              </label>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={e => setCode(e.target.value.replace(/\D/g, ''))}
                placeholder="123456"
                required
                className="w-full border border-gray-300 rounded-md px-3 py-2 text-sm tracking-widest focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent"
              />
            </div>
          )}

          {/* Password */}
          {mode !== 'forgot' && <div>
            <label className="block text-xs font-medium text-gray-500 uppercase tracking-wide mb-1">
              {mode === 'reset' ? 'Contraseña nueva' : 'Contraseña'}
            </label>
            <div className="relative">
              <input
                type={showPass ? 'text' : 'password'}
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="Mínimo 8 caracteres"
                required
                className="w-full border border-gray-300 rounded-md px-3 py-2 pr-10 text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent"
              />
              <button
                type="button"
                onClick={() => setShowPass(v => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 transition-colors"
                tabIndex={-1}
                aria-label={showPass ? 'Ocultar contraseña' : 'Mostrar contraseña'}
              >
                <EyeIcon open={showPass} />
              </button>
            </div>
            {mode === 'login' && (
              <button type="button" onClick={() => switchMode('forgot')}
                className="mt-1.5 text-xs text-primary hover:underline">
                ¿Olvidaste tu contraseña?
              </button>
            )}
          </div>}

          {notice && (
            <p className="text-xs text-green-700 bg-green-50 border border-green-200 rounded-md px-3 py-2">
              {notice}
            </p>
          )}

          {error && (
            <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-md px-3 py-2">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full bg-primary hover:bg-primary-dark text-white font-semibold py-2.5 rounded-md text-sm transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {loading ? 'Cargando...' : { login: 'Iniciar sesión', register: 'Crear cuenta', forgot: 'Enviar código', reset: 'Cambiar contraseña' }[mode]}
          </button>

          {mode === 'register' && (
            <p className="text-center text-xs text-gray-400 leading-relaxed">
              Al crear tu cuenta aceptas los{' '}
              <a href="https://yourbusinesspos.com/terminos" target="_blank" rel="noreferrer" className="text-primary hover:underline">Términos de uso</a>
              {' '}y la{' '}
              <a href="https://yourbusinesspos.com/privacidad" target="_blank" rel="noreferrer" className="text-primary hover:underline">Política de privacidad</a>.
            </p>
          )}
        </form>

        {/* Switch between login / register */}
        {(mode === 'forgot' || mode === 'reset') ? (
          <p className="text-center text-xs text-gray-400 mt-5">
            <button onClick={() => switchMode('login')} className="text-primary font-semibold hover:underline">
              Volver a iniciar sesión
            </button>
          </p>
        ) : <p className="text-center text-xs text-gray-400 mt-5">
          {mode === 'login' ? '¿No tienes cuenta?' : '¿Ya tienes cuenta?'}{' '}
          <button
            onClick={() => switchMode(mode === 'login' ? 'register' : 'login')}
            className="text-primary font-semibold hover:underline"
          >
            {mode === 'login' ? 'Regístrate' : 'Inicia sesión'}
          </button>
        </p>}
      </div>
    </div>
  )
}
