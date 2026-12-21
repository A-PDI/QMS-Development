import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { fileURLToPath } from 'url'
import { createBuildInfo, devBuildInfo } from './build-info.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Metadata is generated once, before Vite compiles anything, and the same
// object is embedded in the bundle, the HTML and dist/version.json (which
// Express serves from /api/version).
export default defineConfig(({ command }) => {
  const build = command === 'build' ? createBuildInfo({ dir: __dirname }) : devBuildInfo(__dirname)
  return {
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
  }
})
