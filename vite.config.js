import { defineConfig } from "vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { VitePWA } from "vite-plugin-pwa";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;
// adapter-static writes build/index.html after the client bundle is built, so
// it is not in the bundle scan. List it explicitly and revision it per build.
const buildRevision = Date.now().toString(36);

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [
    sveltekit(),
    VitePWA({
      // The app is registered manually in PwaPrompts.svelte so the Tauri
      // webview never touches the service worker API and updates wait for the
      // user instead of reloading mid-stroke.
      registerType: "prompt",
      injectRegister: null,
      base: "/",
      scope: "/",
      includeAssets: ["icons/apple-touch-icon.png"],
      manifest: {
        id: "/",
        name: "Inkwell",
        short_name: "Inkwell",
        description:
          "A Procreate-style raster painting app for pen tablets.",
        theme_color: "#2b2b2b",
        background_color: "#2b2b2b",
        display: "standalone",
        orientation: "any",
        start_url: "/",
        scope: "/",
        categories: ["graphics", "productivity"],
        icons: [
          {
            src: "/icons/icon-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/icons/icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/icons/icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,ico,json}"],
        globIgnores: [
          "**/svelte.svg",
          "**/tauri.svg",
          "**/vite.svg",
          "icons/**",
        ],
        additionalManifestEntries: [{ url: "/", revision: buildRevision }],
        navigateFallback: "/",
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: false,
      },
    }),
  ],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || "127.0.0.1",
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
