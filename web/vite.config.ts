import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  // The web app shares the server's .env. Only names starting with VITE_ ever reach the browser.
  envDir: '..',
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
