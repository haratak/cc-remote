import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'

// https://vite.dev/config/
export default defineConfig({
  define: {
    __BUILD_VERSION__: JSON.stringify('v39'),
  },
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    proxy: {
      '/stream': 'http://localhost:7888',
      '/send': 'http://localhost:7888',
      '/key': 'http://localhost:7888',
      '/sessions': 'http://localhost:7888',
      '/windows': 'http://localhost:7888',
      '/window': 'http://localhost:7888',
      '/session': 'http://localhost:7888',
      '/status': 'http://localhost:7888',
      '/files': 'http://localhost:7888',
      '/files/search': 'http://localhost:7888',
      '/files/read': 'http://localhost:7888',
      '/files/write': 'http://localhost:7888',
      '/files/mkdir': 'http://localhost:7888',
      '/files/delete': 'http://localhost:7888',
      '/files/rename': 'http://localhost:7888',
      '/system-stats': 'http://localhost:7888',
      '/manifest.json': 'http://localhost:7888',
      '/icon.svg': 'http://localhost:7888',
      '/sw.js': 'http://localhost:7888',
    },
  },
})
