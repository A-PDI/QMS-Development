import axios from 'axios'
import { beginOperation, busy, workRevision, writeFailed } from './updateWork'
import { sessionExpired } from './updates'
import { clearAuth } from './auth'

const transport = axios.getAdapter(axios.defaults.adapter)
const api = axios.create({
  async adapter(config) {
    if (config.method === 'get') return transport(config)
    const done = beginOperation()
    try {
      return await transport(config)
    } catch (error) {
      if (!config.url.startsWith('/auth/')) writeFailed()
      throw error
    } finally {
      done()
    }
  },
  baseURL: '/api',
  headers: { 'Content-Type': 'application/json' },
})

// Attach the app JWT (obtained from /api/auth/entra) to every request
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('pdi_token')
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

// Handle expired / invalid app JWTs.
// When the app JWT expires (8h), clear local auth state and send the user to
// /login. Login.jsx will detect the active MSAL session and silently re-exchange
// it for a new app JWT — the user won't need to click "Sign in" again unless
// their Microsoft session has also expired.
api.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.status === 401 && err.config?.headers?.Authorization === `Bearer ${localStorage.getItem('pdi_token')}`) {
      clearAuth()
      // A delayed 401 must never navigate away from an active editor.
      if (busy() || workRevision()) sessionExpired()
      else window.location.replace('/login')
    }
    return Promise.reject(err)
  }
)

export default api
