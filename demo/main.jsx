// Website demo: the real app UI (src/renderer) running on sample data from mockApi.js.
import React from 'react'
import ReactDOM from 'react-dom/client'
import { installMockApi } from './mockApi'
import App from '../src/renderer/App'
import '../src/renderer/styles/globals.css'

const lang = new URLSearchParams(location.search).get('lang')
if (lang === 'es' || lang === 'en') localStorage.setItem('lang', lang)
installMockApi()

ReactDOM.createRoot(document.getElementById('root')).render(<App />)
