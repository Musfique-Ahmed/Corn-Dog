import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  root: path.resolve(__dirname, 'client'),
  build: {
    outDir: path.resolve(__dirname, 'client/dist'),
    emptyOutDir: true,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'client/src'),
      '@shared': path.resolve(__dirname, 'shared'),
    },
  },
  server: {
    port: Number(process.env.CLIENT_PORT || 5173),
    host: '127.0.0.1',
    proxy: {
      '/api': {
        // Default 3030 matches .env (SERVER_PORT=3030). Vite does not auto-load
        // project-root .env files, so set SERVER_PORT in the shell or rely on this
        // default. Override at startup: SERVER_PORT=4000 npx vite
        target: `http://127.0.0.1:${Number(process.env.SERVER_PORT || 3030)}`,
        changeOrigin: true,
      },
    },
  },
});
