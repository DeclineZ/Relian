import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// In dev, "/api" is proxied to the backend (run `npm run dev` in ../backend).
// Point VITE_PROXY_TARGET elsewhere to develop against a remote backend.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/api': process.env.VITE_PROXY_TARGET || 'http://localhost:5001',
    },
  },
})
