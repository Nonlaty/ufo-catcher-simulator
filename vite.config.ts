import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  worker: { format: 'es' },
  // Resolve Rapier's raw exports to the wasm-bindgen glue. The loader
  // initializes this module explicitly with the separately emitted WASM.
  resolve: {
    alias: [{ find: /^\.\/rapier_wasm3d$/, replacement: '@dimforge/rapier3d-simd/rapier_wasm3d_bg.js' }],
  },
  optimizeDeps: { exclude: ['@dimforge/rapier3d-simd'] },
});
