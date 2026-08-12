import react from "@vitejs/plugin-react-swc"
import { defineConfig } from "vite"

// Local dev runs through `pnpm dev` (vercel dev), which serves the emulated
// middleware.ts (basic-auth gate) in front of this dev server.
export default defineConfig({
  plugins: [react()],
})
