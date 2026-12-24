import { defineConfig } from 'vite';

export default defineConfig(({ command }) => ({
  // Beside the page, whatever folder it is published in (GitHub Pages: /Bodhi/).
  base: command === 'build' ? './' : '/',
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: true,
    // The licences of the libraries inside the build, published with it.
    license: { fileName: 'licenses.md' },
  },
}));
