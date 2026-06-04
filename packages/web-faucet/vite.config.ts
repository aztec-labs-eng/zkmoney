import react from "@vitejs/plugin-react-swc"
import { defineConfig } from "vite"

// Local dev: `vercel dev` serves the serverless function on :3000, `pnpm dev`
// serves the SPA on :5173. The proxy routes /api/* POSTs from the Vite dev
// server to the function so the browser hits a single origin.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": "http://localhost:3000",
    },
  },
})
