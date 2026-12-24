import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3000' },
  },
  build: {
    sourcemap: true,
    // ERP + Telegram Mini App «Мої замовлення» (/tg)
    rollupOptions: { input: { main: 'index.html', tg: 'tg.html' } },
  },
});
