import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { handleBulkepin } from './supabase/functions/_shared/bulkepin.ts'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env }
  return {
    server: { proxy: { '/api/sources': 'http://127.0.0.1:3001' } },
    plugins: [react(), tailwindcss(), {
      name: 'bulkepin-catalog',
      configureServer(server) {
        server.middlewares.use('/api/suppliers/bulkepin', async (req, res) => {
          if (req.method !== 'GET' && req.method !== 'OPTIONS') {
            res.writeHead(405, { Allow: 'GET, OPTIONS' })
            res.end()
            return
          }
          const request = new Request(`http://localhost/${req.url || ''}`, {
            method: req.method,
            headers: { authorization: req.headers.authorization || '' },
          })
          const result = await handleBulkepin(request, {
            apiKey: env.BULKEPIN_API_KEY || '',
            supabaseUrl: env.VITE_SUPABASE_URL || '',
            supabaseAnonKey: env.VITE_SUPABASE_ANON_KEY || '',
          })
          res.writeHead(result.status, Object.fromEntries(result.headers.entries()))
          res.end(await result.text())
        })
      },
    }],
  }
})

