import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@droplink/shared': resolve(__dirname, '../../packages/shared/src/index.ts') },
  },
  build: { outDir: 'dist/renderer', emptyOutDir: true },
});
