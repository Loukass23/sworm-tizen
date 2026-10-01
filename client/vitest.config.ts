import path from "path"
import { defineConfig } from "vitest/config"
import react from "@vitejs/plugin-react"

// Kept separate from `vite.config.ts` (which injects the Tizen bootstrap) so the
// app build stays lean. Mirrors the `@` alias so tests resolve modules the same
// way the app does.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
})
