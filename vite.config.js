import { defineConfig } from 'vite'

export default defineConfig({
  // source files live in the my-project subfolder
  root: 'my-project',
  base: './',                     // use relative paths so assets load under /PaintedWorld/
  server: {
    host: '127.0.0.1'
  },
  build: {
    // write the production bundle to ../dist so it ends up at the repo root
    outDir: '../dist',
    emptyOutDir: true
  }
})