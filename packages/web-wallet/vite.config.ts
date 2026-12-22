import { webPasskeyBuildPlugin } from "@obsidion/passkey-web"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "path"
import react from "@vitejs/plugin-react"
import {
  defaultClientConditions,
  defineConfig,
  loadEnv,
  type Connect,
  type Plugin,
  type ProxyOptions,
} from "vite"
import { nodePolyfills } from "vite-plugin-node-polyfills"
import { BASIC_AUTH_CHALLENGE, gateBasicAuth, isPublicPath } from "./basicAuth.js"
import { bakedConfigProfile } from "./bakedConfigProfile.js"
import { bbWasmAsset } from "./bbWasmAsset.js"
import { resolveBuildCommit } from "./buildCommit.js"
import { desktopSettingsGuard } from "./desktopSettingsGuard.js"
import { nativePasskeyLock } from "./nativePasskeyLock.js"
import {
  mountProxies,
  parsePublicOrigin,
  publicOrigin,
  serviceMounts,
  type Setting,
} from "./serviceMounts.js"
import { slimArtifactsIfAsked } from "./slimArtifacts.js"
import { socialPreview } from "./socialPreview.js"
import { sourceGenerations } from "./sourceGenerations.js"
import { startupImages } from "./startupImages.js"
import { metricsBuildPlugin } from "@obsidion/metrics-policy/build"

const require = createRequire(import.meta.url)

const crossOriginIsolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
}

const MARKET_READ = /^\/svc\/market\/v2\/cryptocurrency\/quotes\/latest\?id=\d{1,7}$/

function backendProxies(target: Setting, mounts: Record<string, string>) {
  return {
    ...mountProxies(mounts),
    "/svc/predicate": {
      target: target("PREDICATE_TARGET", "https://api.predicate.io"),
      changeOrigin: true,
      rewrite: (path: string) => path.replace(/^\/svc\/predicate/, ""),
      headers: { "content-type": "application/json" },
    },
    "/svc/prices": {
      target: target("PRICES_TARGET", "https://coins.llama.fi"),
      changeOrigin: true,
      rewrite: (path: string) => path.replace(/^\/svc\/prices/, ""),
    },
    "/svc/market": {
      target: target("MARKET_TARGET", "https://pro-api.coinmarketcap.com"),
      changeOrigin: true,
      rewrite: (path: string) => path.replace(/^\/svc\/market/, ""),
      headers: { "X-CMC_PRO_API_KEY": target("CMC_API_KEY", "") },
      bypass: (req) =>
        req.method === "GET" && MARKET_READ.test(req.url ?? "") ? undefined : false,
    } satisfies ProxyOptions,
    "/svc/usage": {
      target: target("ANALYTICS_TARGET", "http://localhost:5070"),
      changeOrigin: true,
      rewrite: (path: string) => path.replace(/^\/svc\/usage/, "/v1/usage"),
      headers: { "x-metrics-key": process.env.ANALYTICS_METRICS_KEY ?? "0".repeat(64) },
      configure: (proxy) => {
        proxy.on("proxyReq", (proxyReq) => proxyReq.removeHeader("x-viewer-geo"))
      },
    } satisfies ProxyOptions,
  }
}

const shimResolveFix: Plugin = {
  name: "node-polyfills-shim-resolve-fix",
  resolveId(source, _importer, options) {
    if ((options as { scan?: boolean } | undefined)?.scan) return undefined
    if (/^vite-plugin-node-polyfills\/shims\/(buffer|global|process)$/.test(source)) {
      return require.resolve(source).replace(/dist\/index\.cjs$/, "dist/index.js")
    }
  },
}

const sqliteRuntimeAssets: Plugin = {
  name: "sqlite-runtime-assets",
  apply: "build",
  generateBundle() {
    for (const file of ["sqlite3.wasm", "sqlite3-opfs-async-proxy.js"]) {
      this.emitFile({
        type: "asset",
        fileName: `assets/${file}`,
        source: readFileSync(require.resolve(`@aztec-labs/sqlite3mc-wasm/vendor/jswasm/${file}`)),
      })
    }
  },
}

const wasmContentType: Plugin = {
  name: "wasm-content-type",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url?.endsWith(".wasm") || req.url?.includes(".wasm?")) {
        res.setHeader("Content-Type", "application/wasm")
      }
      next()
    })
  },
}

const pathOf = (url: string | undefined) => (url ?? "").split("?")[0]

const basicAuthGate: Plugin = {
  name: "basic-auth-gate",
  configureServer: gateServer,
  configurePreviewServer: gateServer,
}

function gateServer(server: { middlewares: Connect.Server }) {
  server.middlewares.use((req, res, next) => {
    if (isPublicPath(req.method, pathOf(req.url))) return next()
    const { verdict, setCookie } = gateBasicAuth(req.headers)
    if (setCookie) res.appendHeader("Set-Cookie", setCookie)
    if (verdict !== "challenge") return next()
    res.statusCode = 401
    res.setHeader("WWW-Authenticate", BASIC_AUTH_CHALLENGE)
    res.end("Authentication required")
  })
}

const buildTarget = process.env.VITE_PROFILER === "true" ? "chrome54" : undefined

export default defineConfig(({ command, mode, isPreview }) => {
  const local = loadEnv(mode, process.cwd(), "")
  const setting: Setting = (name, fallback) => process.env[name] || local[name] || fallback
  const mounts = serviceMounts(setting)
  const devServer = command === "serve" && !isPreview
  const origin = devServer ? parsePublicOrigin(setting("SANDBOX_PUBLIC_ORIGIN", "")) : undefined
  const passkeyRpId = origin && { VITE_PASSKEY_RP_ID: origin.hostname }
  const env: Record<string, string> = { ...loadEnv(mode, process.cwd(), "VITE_"), ...passkeyRpId }
  return {
    define: {
      "process.env": JSON.stringify({ LOG_LEVEL: process.env.PXE_LOG_LEVEL ?? "info" }),
      "__BUILD_COMMIT__": JSON.stringify(resolveBuildCommit(env)),
      ...(env.VITE_E2E_WALLET_HOOK === "true"
        ? {}
        : { "globalThis.__KV_SKIP_VALUE_HASH": "false" }),
      ...(passkeyRpId && {
        "import.meta.env.VITE_PASSKEY_RP_ID": JSON.stringify(passkeyRpId.VITE_PASSKEY_RP_ID),
      }),
    },
    ...(buildTarget ? { build: { target: buildTarget } } : {}),
    plugins: [
      webPasskeyBuildPlugin(env),
      metricsBuildPlugin("wallet"),
      react(),
      nodePolyfills({ include: ["buffer", "assert", "util", "path"] }),
      shimResolveFix,
      sqliteRuntimeAssets,
      bbWasmAsset(),
      ...slimArtifactsIfAsked(process.env),
      wasmContentType,
      basicAuthGate,
      bakedConfigProfile(),
      desktopSettingsGuard(),
      startupImages(env),
      socialPreview(env),
      nativePasskeyLock(),
      sourceGenerations(),
      ...(origin ? [publicOrigin(origin, mounts)] : []),
    ],
    optimizeDeps: {
      exclude: ["@xmtp/wasm-bindings", "@xmtp/browser-sdk", "@xmtp/content-type-primitives"],
      include: ["@xmtp/proto", "jsqr", "vite-plugin-node-polyfills/shims/buffer"],
    },
    server: {
      headers: crossOriginIsolation,
      proxy: backendProxies(setting, mounts),
    },
    preview: { headers: crossOriginIsolation, proxy: backendProxies(setting, mounts) },
    resolve: {
      ...(command === "serve" ? { conditions: ["source", ...defaultClientConditions] } : {}),
      alias: {
        "@obsidion/web-ds": path.resolve(__dirname, "../design-system/src/index.ts"),
        "@crate-crypto/node-eth-kzg": path.resolve(__dirname, "src/shims/node-eth-kzg.ts"),
        "node:module": path.resolve(__dirname, "src/shims/node-module.ts"),
      },
    },
  }
})
