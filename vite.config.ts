import { resolve } from 'node:path';
import { defineConfig, type ProxyOptions } from 'vite';
import tailwindcss from '@tailwindcss/vite';

const SHOHOZ_PROXY: Record<string, ProxyOptions> = {
  '/api/shohoz': {
    target: 'https://railspaapi.shohoz.com',
    changeOrigin: true,
    secure: true,
    rewrite: (path) => path.replace(/^\/api\/shohoz/, ''),
    configure(proxy) {
      proxy.on('proxyReq', (proxyReq) => {
        proxyReq.setHeader('Origin', 'https://eticket.railway.gov.bd');
        proxyReq.setHeader('Referer', 'https://eticket.railway.gov.bd/');
      });
    },
  },
};

export default defineConfig({
  plugins: [tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: SHOHOZ_PROXY,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    proxy: SHOHOZ_PROXY,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    minify: true,
    modulePreload: false,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
      },
      output: {
        entryFileNames: 'assets/[name].js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/[name].[ext]',
        manualChunks(id) {
          if (id.includes('trains.json')) {
            return 'trains-data';
          }
          return undefined;
        },
      },
    },
  },
});
