import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Absolute asset URLs: the app is served from the domain root, and relative
  // paths break every deep link (/title/movie-27205 would look for
  // /title/assets/... and get the SPA fallback HTML instead of the bundle).
  base: '/',
});