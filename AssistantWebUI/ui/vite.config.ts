import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// In dev the SPA runs on the Vite server; /api requests are proxied to server.py
// (UI_SERVER, default http://127.0.0.1:8081). changeOrigin stays false so that the
// browser Origin still matches the Host header accepted by server.py.
const uiServer = process.env.UI_SERVER ?? 'http://127.0.0.1:8081';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': { target: uiServer, changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
  test: {
    environment: 'node',
  },
});
