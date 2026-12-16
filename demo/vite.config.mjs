// Builds the website demo into landing/demo/. Run: npm run build:demo
import { resolve } from 'path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'

const root = resolve(__dirname, '..')
export default defineConfig({
  root: __dirname,
  base: './',
  plugins: [react()],
  resolve: { alias: { '@renderer': resolve(root, 'src/renderer') } },
  css: { postcss: { plugins: [tailwindcss({ config: resolve(root, 'tailwind.config.js'), content: [resolve(root, 'src/renderer/**/*.{js,jsx,html}')] }), autoprefixer()] } },
  build: { outDir: resolve(root, 'landing/demo'), emptyOutDir: true },
})
