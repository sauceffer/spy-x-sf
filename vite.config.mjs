import {defineConfig} from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // In development the realtime game server runs separately (`npm run dev-server`).
      // Socket.IO is mounted under this prefix on both the standalone server and Vercel.
      '/api/server': {
        target: `http://localhost:${process.env.PORT || 3000}`,
        ws: true,
        changeOrigin: true,
      },
    },
  },
  resolve: {
    alias: [
      { find: '@app', replacement: '/app' },
      { find: '@actions', replacement: '/app/actions' },
      { find: '@components', replacement: '/app/components' },
      { find: '@containers', replacement: '/app/containers' },
      { find: '@hooks', replacement: '/app/hooks' },
      { find: '@images', replacement: '/app/images' },
      { find: '@reducers', replacement: '/app/reducers' },
      { find: '@selectors', replacement: '/app/selectors' },
      { find: '@services', replacement: '/app/services' },
      { find: '@styles', replacement: '/app/styles' },
      { find: '@utils', replacement: '/app/utils' },
    ],
  },
})
