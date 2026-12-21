import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const build = {
  version: JSON.parse(readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version,
  buildId: randomUUID(),
  buildDate: new Date().toISOString(),
}

export default defineConfig({
  define: { __QMS_BUILD__: JSON.stringify(build) },
  plugins: [react(), {
    name: 'qms-version',
    transformIndexHtml() {
      return ['version', 'buildId'].map(key => ({
        tag: 'meta', attrs: { name: 'qms-' + key, content: build[key] },
      }))
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify(build) })
    },
  }],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      '/uploads': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
})
