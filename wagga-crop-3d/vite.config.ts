import { defineConfig } from 'vite';

// base: './' is CRITICAL for this project: the built app must load correctly
// from GitHub Pages project subpaths (e.g. /CropMap_3D/) and Cloudflare Pages.
// publicDir stays at the default ('public') so public/data/ is served as-is.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
  },
  server: {
    host: '127.0.0.1',
  },
  // Remote viewing over Tailscale: allow the machine's hostnames/IP.
  // `true` is acceptable here because the surface is a private tailnet,
  // not the public internet.
  preview: {
    host: '0.0.0.0',
    allowedHosts: true,
  },
});
