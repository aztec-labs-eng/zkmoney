import react from "@vitejs/plugin-react-swc"
import { defineConfig } from "vite"

// Local dev runs through `pnpm dev` (vercel dev), which serves the emulated
// middleware.ts (basic-auth gate) in front of this dev server.
export default defineConfig({
  plugins: [react()],
  // The eligibility prover worker (lib/eligibility/prover/worker.ts) pulls bb.js + noir_js, which
  // code-split; only the "es" worker format supports that.
  worker: { format: "es" },
  // The wasm-carrying prover deps must not be pre-bundled: esbuild rewrites their import.meta.url
  // base to /node_modules/.vite/deps/, where the sibling .wasm files don't exist, so the dev
  // server's SPA fallback answers the wasm fetch with index.html (the "Incorrect response MIME
  // type" proving failure). Excluded, they serve as native ESM from their real paths and the wasm
  // resolves (and vite dev serves .wasm as application/wasm).
  optimizeDeps: {
    exclude: ["@noir-lang/noir_js", "@noir-lang/acvm_js", "@noir-lang/noirc_abi", "@aztec/bb.js"],
    // CJS deps imported by the excluded packages still need pre-bundling to be importable as ESM.
    include: [
      "@aztec/bb.js > pako",
      "@aztec/bb.js > comlink",
      "@aztec/bb.js > idb-keyval",
      "@aztec/bb.js > msgpackr",
      "@aztec/bb.js > tslib",
    ],
  },
})
