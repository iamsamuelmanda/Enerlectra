import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default defineConfig({
  plugins: [react()],
  root: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@assets': path.resolve(__dirname, './src/assets'),
      '@components': path.resolve(__dirname, './src/components'),
      '@hooks': path.resolve(__dirname, './src/hooks'),
      '@pages': path.resolve(__dirname, './src/pages'),
      '@services': path.resolve(__dirname, './src/services'),
      '@features': path.resolve(__dirname, './src/features'),
      '@lib': path.resolve(__dirname, './src/lib'),
      '@types': path.resolve(__dirname, './src/types'),
      '@clusters': path.resolve(__dirname, './src/features/clusters'),
      '@clusters-components': path.resolve(__dirname, './src/features/clusters/components'),
      '@simulation': path.resolve(__dirname, './src/features/simulation'),
      '@simulation-components': path.resolve(__dirname, './src/features/simulation/components'),
    },
  },
  server: {
    port: 3000,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
        secure: false,
      },
    },
  },
  build: {
    outDir: './dist',
    emptyOutDir: true,
    // Production source maps expose original frontend source to every visitor.
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/node_modules\/(react|react-dom|react-router-dom)\//.test(id)) return 'vendor';
          if (id.includes('node_modules/recharts/')) return 'charts';
          if (/node_modules\/(framer-motion|lucide-react)\//.test(id)) return 'ui';
          return undefined;
        },
      },
    },
  },
});
