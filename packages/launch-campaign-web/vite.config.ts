import devServer from "@hono/vite-dev-server"
import react from "@vitejs/plugin-react-swc"
import { defineConfig, type PluginOption } from "vite"

// Local dev is plain `pnpm dev` (vite): the SPA with HMR, plus the whole backend (src/api/dev.ts)
// served in-process by @hono/vite-dev-server on the same origin.
export default defineConfig({
  plugins: [
    react(),
    devServer({
      entry: "src/api/dev.ts",
      // The plugin handles every non-excluded request, so exclude-by-inversion: only /api and
      // /invite/:code reach the backend and everything else stays with Vite. This keeps dev
      // behavior identical to production routing (unknown /api paths get the API's JSON 404,
      // never the SPA).
      exclude: [/^(?!\/(api(\/|\?|$)|invite\/))/],
      // The invite landing page HTML needs no Vite client injection (it instantly redirects).
      injectClientScript: false,
      // The monorepo holds several vite instances (sdk pins its own); the plugin's Plugin type
      // can resolve against a sibling instance, so pin it to this package's.
    }) as PluginOption,
  ],
  // Prefer 3000 (the X OAuth app registers http://localhost:3000/api/auth/callback/twitter, and
  // BETTER_AUTH_URL defaults to that origin) but fall back to the next free port when it's taken;
  // everything except the Sign in with X round trip works on the fallback.
  server: { port: 3000 },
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
