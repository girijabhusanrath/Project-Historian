import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': { target: 'http://127.0.0.1:3000', changeOrigin: true },
      '/telemetry-api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/telemetry-api/, '/api')
      },
      '/ws': { target: 'ws://127.0.0.1:3001', ws: true, changeOrigin: true }
    }
  }
});
