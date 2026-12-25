import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  // Relative paths keep the built app usable at a GitHub Pages project URL.
  base: './',
  plugins: [react()],
})
