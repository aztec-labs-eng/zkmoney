import { defineConfig } from "vite"
export default defineConfig({
  root: new URL("./evidence", import.meta.url).pathname,
  cacheDir: new URL("./.cache-evidence", import.meta.url).pathname,
  optimizeDeps: { exclude: ["pdfjs-dist", "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"] },
  server: {
    host: "127.0.0.1",
    port: 4179,
    strictPort: true,
  },
  build: { target: "es2022", outDir: "../dist-evidence", emptyOutDir: true },
})
