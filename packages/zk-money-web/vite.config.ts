/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react-swc"
import { defineConfig } from "vitest/config"

// Standalone static SPA — no `/api` proxy (unlike web-faucet, this page holds no
// secrets and calls the gateway + address-registry directly from the browser).
// Vitest config is colocated here (jsdom for the React component tests).
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./vitest.setup.ts"],
  },
})
