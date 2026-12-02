import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev: the SPA calls /api/v1/* on the same origin; Vite proxies it to the FastAPI server.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': { target: 'http://localhost:8000', changeOrigin: false } } },
});
