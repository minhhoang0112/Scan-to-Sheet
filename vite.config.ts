import fs from 'node:fs';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react(), ...(mode === 'https' ? [basicSsl()] : [])],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: fs.existsSync('./tests/setup.ts') ? ['./tests/setup.ts'] : [],
    exclude: ['node_modules/**', 'dist/**', 'tests/e2e/**'],
  },
}));
