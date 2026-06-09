import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

// Standalone static SPA — no `/api` proxy (unlike web-faucet, this page holds
// no secrets and calls the gateway directly from the browser). Test config
// lives in vitest.config.ts so this build config can use the React plugin's
// Vite types without colliding with Vitest's bundled Vite types.
export default defineConfig({
  plugins: [react()],
})
