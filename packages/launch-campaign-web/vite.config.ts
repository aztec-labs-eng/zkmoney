/// <reference types="vitest/config" />
import { fileURLToPath } from "node:url"
import { webPasskeyBuildPlugin } from "@obsidion/passkey-web"
import devServer from "@hono/vite-dev-server"
import react from "@vitejs/plugin-react-swc"
import { defineConfig, loadEnv, type Connect, type PluginOption } from "vite"
import { metricsBuildPlugin } from "@obsidion/metrics-policy/build"
import { ELIGIBILITY_LISTS_ENV } from "./lib/eligibility/anchor"
import { CAMPAIGN_BASE_PATH, siteUrl } from "./lib/sitePath"
import {
  configuredEligibilityLists,
  writeEligibilityArtifact,
} from "./scripts/lib/eligibility-artifact"
import { walletOriginFrom } from "./src/registration/handoff"

const publicDir = fileURLToPath(new URL("public", import.meta.url))

// Local dev is plain `pnpm dev` (vite): the SPA with HMR at localhost:3000/launch/, plus the whole
// backend (src/api/dev.ts) served in-process by @hono/vite-dev-server on the same origin.
const redirectBarePrefix: Connect.NextHandleFunction = (req, res, next) => {
  const url = req.url ?? ""
  if (url !== CAMPAIGN_BASE_PATH && !url.startsWith(`${CAMPAIGN_BASE_PATH}?`)) return next()
  res.writeHead(302, { location: `${CAMPAIGN_BASE_PATH}/${url.slice(CAMPAIGN_BASE_PATH.length)}` })
  res.end()
}

export default defineConfig(({ mode }) => {
  // The wallet is the same origin, so the hand-off needs no URL. An explicit VITE_WALLET_URL (a
  // wallet served elsewhere, for local work) must still be https or http://localhost.
  const env = loadEnv(mode, process.cwd(), "VITE_")
  if (env.VITE_WALLET_URL) walletOriginFrom(env.VITE_WALLET_URL)
  return {
    base: `${CAMPAIGN_BASE_PATH}/`,
    plugins: [
      {
        // The eligible-address leaf hashes are served as a static file named by their root: 11 MB
        // for the real list, past what the API Lambda can return. Generated into publicDir, so the
        // dev server, previews and production all serve the one path the client asks for, and a
        // list that does not hash to the committed root stops the build here.
        name: "eligibility-artifact",
        // Written while the config resolves, not from a build hook: the dev server snapshots
        // publicDir as it starts, and a file that appears after that is answered with index.html.
        // Vitest skips it: each test writes its own artifact into a scratch directory.
        config(_, { command }) {
          if (mode === "test") return
          const artifactEnv = { ...process.env, ...env }
          // A build serves the real lists; the dev server starts on the sample unless told
          // otherwise, since hashing the real list takes minutes.
          if (command === "serve" && !artifactEnv[ELIGIBILITY_LISTS_ENV]) {
            artifactEnv[ELIGIBILITY_LISTS_ENV] = "sample"
          }
          const lists = configuredEligibilityLists(artifactEnv)
          if (lists !== "real" && command === "build" && mode === "production") {
            throw new Error(
              `${ELIGIBILITY_LISTS_ENV}=${lists}: a production build serves the real lists only`,
            )
          }
          // The in-process dev API reads the environment and the client gets the same value
          // inlined, so the API's root, the served file and the client's path agree whichever way
          // the value was chosen.
          process.env[ELIGIBILITY_LISTS_ENV] = lists
          const { file, leafCount, bytes, cached } = writeEligibilityArtifact(
            publicDir,
            artifactEnv,
          )
          console.log(
            `eligibility artifact (${lists} lists${cached ? ", unchanged" : ""}): ${leafCount} ` +
              `leaves, ${bytes} bytes -> ${file}`,
          )
          return { define: { [`process.env.${ELIGIBILITY_LISTS_ENV}`]: JSON.stringify(lists) } }
        },
      },
      webPasskeyBuildPlugin(env),
      metricsBuildPlugin("campaign"),
      react(),
      devServer({
        entry: "src/api/dev.ts",
        // The plugin handles every non-excluded request, so exclude-by-inversion: only the
        // campaign's /api and /invite/:code reach the backend and everything else stays with Vite.
        // This keeps dev behavior identical to production routing (unknown /api paths get the
        // API's JSON 404, never the SPA).
        exclude: [new RegExp(`^(?!${CAMPAIGN_BASE_PATH}/(api(/|\\?|$)|invite/))`)],
        // The invite landing page HTML needs no Vite client injection (it instantly redirects).
        injectClientScript: false,
        // The monorepo holds several vite instances (sdk pins its own); the plugin's Plugin type
        // can resolve against a sibling instance, so pin it to this package's.
      }) as PluginOption,
      {
        // Crawlers require absolute URLs in index.html's OG tags, so its __SITE_URL__ placeholder
        // is filled at build time: VITE_SITE_ORIGIN (a variable of the GitHub environment the
        // deploy builds in, e.g. https://wallet.staging.zk.money) plus the campaign's path.
        name: "og-site-url",
        // Before Vite's own pass, which reads og:image as an asset and would prefix `base` to it.
        transformIndexHtml: {
          order: "pre",
          handler: (html: string) =>
            html.replaceAll(
              "__SITE_URL__",
              siteUrl(env.VITE_SITE_ORIGIN || "http://localhost:3000"),
            ),
        },
      },
      {
        // Vite serves the page at `base` with its slash. The bare prefix is what the wallet's bounce
        // and the API's redirects use; the deployed edge rewrites it to the page, so the servers do too.
        name: "site-path-redirect",
        configureServer: (server) => {
          server.middlewares.use(redirectBarePrefix)
        },
        configurePreviewServer: (server) => {
          server.middlewares.use(redirectBarePrefix)
        },
      },
    ],
    // Prefer 3000 (the X OAuth app registers http://localhost:3000/api/auth/callback/twitter, and
    // BETTER_AUTH_URL defaults to that origin) but fall back to the next free port when it's taken;
    // everything except the Sign in with X round trip works on the fallback.
    server: { port: 3000 },
    // Tests prove against the twenty-address sample tree (well-known dev keys), never the real one.
    test: { env: { [ELIGIBILITY_LISTS_ENV]: "sample" } },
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
  }
})
