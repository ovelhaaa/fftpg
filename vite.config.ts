import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import esbuild from 'esbuild';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    base: './',
    build: {
      rollupOptions: {
        input: {
          main: path.resolve(__dirname, 'index.html'),
          audition: path.resolve(__dirname, 'audition.html'),
        },
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      // Bundles the real modular ES AudioWorkletProcessor (src/audio/worklet/processor.js)
      // and all its modular DSP imports into a standalone ESM asset for production builds,
      // compatible with base: './' and zero Function.toString() Blob stringification.
      {
        name: 'bundle-modular-audioworklet',
        apply: 'build',
        async generateBundle() {
          const result = await esbuild.build({
            entryPoints: [path.resolve(__dirname, 'src/audio/worklet/processor.js')],
            bundle: true,
            format: 'esm',
            target: 'es2020',
            minify: true,
            write: false,
          });
          const output = result.outputFiles && result.outputFiles[0];
          if (!output) {
            throw new Error('Failed to bundle modular AudioWorklet processor');
          }
          this.emitFile({
            type: 'asset',
            fileName: 'assets/spectral-lab-worklet.js',
            source: output.text,
          });
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
