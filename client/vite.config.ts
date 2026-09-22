import path from "path"
import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"

// https://vite.dev/config/
export default defineConfig(({ command }) => ({
  // Tizen widgets load assets relative to index.html, so production builds use
  // a relative base while the dev server keeps "/" (needed for the proxy).
  base: command === "build" ? "./" : "/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    target: "es2022",
    cssMinify: "lightningcss",
    sourcemap: false,
    outDir: "dist",
    emptyOutDir: true,
  },
  server: {
    // Expose on the LAN so the Tizen / WebOS target can reach the dev server.
    host: true,
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: "http://127.0.0.1:8080", changeOrigin: true },
      "/media": { target: "http://127.0.0.1:8080", changeOrigin: true },
    },
  },
}))
