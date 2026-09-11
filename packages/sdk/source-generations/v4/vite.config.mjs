import { nodePolyfills } from "vite-plugin-node-polyfills"
import { fileURLToPath } from "node:url"

// This config is copied with the wallet adapter into the isolated v4 SDK, which supplies every
// dependency and artifact. Its output is a separate worker tree, never part of the destination graph.
export default {
  plugins: [nodePolyfills({ include: ["buffer", "assert", "util"] })],
  build: {
    outDir: "migration-browser-dist",
    emptyOutDir: true,
    rollupOptions: {
      input: fileURLToPath(new URL("./worker.mjs", import.meta.url)),
      output: { entryFileNames: "worker.js", format: "es" },
    },
  },
  worker: { format: "es" },
}
