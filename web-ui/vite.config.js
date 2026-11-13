import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // The gateway URL the tests' fetch stubs match on.
    env: { VITE_API_URL: 'http://gateway.test' },
    // Let src/ui/tokens.test.ts read the design tokens with a ?raw import; other CSS stays stubbed.
    css: { include: [/styles\/tokens\.css/] },
  },
});
