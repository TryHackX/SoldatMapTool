import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import { version } from './package.json';

// Files unpacked from a ZIP keep their old dates, so scripts/needs-build.mjs also compares the version
const versionFile = {
  name: 'version-file',
  generateBundle(this: { emitFile(file: { type: 'asset'; fileName: string; source: string }): void }) {
    this.emitFile({ type: 'asset', fileName: 'version.txt', source: version });
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), versionFile],
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, './src/shared'),
    },
  },
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
    // The page comes from this computer: larger files cost nothing, and the start script need not warn about them
    chunkSizeWarningLimit: 2000,
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:' + (process.env.PORT || 4321),
        changeOrigin: false,
      },
    },
  },
});
