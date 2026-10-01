import path from "path"
import { defineConfig, type Plugin } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"

// Injects the Samsung webapis bootstrap script into the built index.html only
// when targeting the TV (via `vite build --mode tizen`). `$WEBAPIS` is a
// Tizen placeholder resolved on-device; a desktop build leaves it untouched.
function tizenWebApisInject(): Plugin {
  let isTv = false
  return {
    name: "tizen-webapis-inject",
    config(_config, env) {
      isTv = env.mode === "tizen" || process.env.TIZEN === "1"
    },
    transformIndexHtml(html) {
      if (!isTv) return html
      return {
        html,
        tags: [
          {
            tag: "script",
            attrs: { type: "text/javascript", src: "$WEBAPIS/webapis/webapis.js" },
            injectTo: "head",
          },
        ],
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => ({
  // Tizen widgets load assets relative to index.html, so production builds use
  // a relative base while the dev server keeps "/" (needed for the proxy).
  base: command === "build" ? "./" : "/",
  plugins: [react(), tailwindcss(), tizenWebApisInject()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    target: "es2022",
    cssMinify: "lightningcss",
    sourcemap: false,
    // `client/tizen` is the single Tizen web project (config.xml + icon + the
    // built index.html/assets), so the Tizen Studio / VS Code extension sees one
    // complete app. Never empty it — that would delete config.xml/icon.png; the
    // `build:tizen` script cleans just the generated files first.
    // The plain web build (served by the Rust backend) goes to `client/dist`.
    outDir: mode === "tizen" ? "tizen" : "dist",
    emptyOutDir: mode !== "tizen",
  },
  server: {
    // Expose on the LAN so the Tizen / WebOS target can reach the dev server.
    host: true,
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: "http://127.0.0.1:8080", changeOrigin: true, ws: true },
      "/media": { target: "http://127.0.0.1:8080", changeOrigin: true },
    },
  },
}))
