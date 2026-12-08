import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Set DOCS_BASE for subpath deploys (GitHub Pages uses /space-elevator/)
  base: process.env.DOCS_BASE || '/',
  // Off the common dev ports, and next to seaq (5417) and serenity-now (5418).
  // The pages import examples/ from the repo root.
  server: { port: 5419, fs: { allow: ['../..'] } },
  preview: { port: 5419 },
});
