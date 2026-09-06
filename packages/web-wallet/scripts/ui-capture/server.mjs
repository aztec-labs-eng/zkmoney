import path from "node:path"
import { fileURLToPath } from "node:url"
import { createServer } from "vite"

export const walletDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")

// Public development values. The application validates this through config-client as usual.
const field = (n) => `0x${n.toString(16).padStart(64, "0")}`
export const profile = {
  profileId: "ui-capture",
  network: "sandbox",
  publishedAt: "2026-08-12T00:00:00.000Z",
  expiresAt: "2099-01-01T00:00:00.000Z",
  shared: { l1ChainId: 31337, xmtpEnv: "local", rollupVersion: "1821665230" },
  current: "0.0.1",
  versions: {
    "0.0.1": {
      schemaVersion: "1",
      deployedAt: "2026-08-12T00:00:00.000Z",
      nodeUrl: "http://node.ui-capture.invalid",
      l1RpcUrl: "http://l1.ui-capture.invalid",
      accountServiceUrl: "http://account.ui-capture.invalid",
      zkmoneyApiUrl: "http://analytics.ui-capture.invalid",
      paylinkDomain: "http://paylink.ui-capture.invalid",
      oxide: {
        manifestUrl: "http://oxide.ui-capture.invalid/sandbox.json",
        stack: "v5",
        expectedEntryTimestamp: "2026-08-01T09:00:00.000Z",
      },
      contracts: {
        accountFactory: { address: "0x2c5eabc1c0ff859900efbe47a55e8f171d6ac001" },
        obsidionAccountAlpha: { classId: field(102) },
        paylinkDirect: { classId: field(106) },
        paylinkEmail: { classId: field(107) },
        claimFpc: { classId: field(108), address: field(109) },
      },
    },
  },
}

export async function startCaptureServer(port) {
  // The capture process owns its environment. Never inherit network profiles or local .env files.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("VITE_") || key.startsWith("BASIC_AUTH_")) delete process.env[key]
  }
  const origin = `http://127.0.0.1:${port}`
  const captureProfile = structuredClone(profile)
  captureProfile.versions["0.0.1"].oxide.manifestUrl = `${origin}/__ui-capture/oxide.json`
  Object.assign(process.env, {
    VITE_NETWORK: "sandbox",
    VITE_CONFIG_PROFILE_URL: `${origin}/__ui-capture/profile.json`,
    VITE_CONFIG_EXPECTED_PROFILE_ID: profile.profileId,
  })
  const server = await createServer({
    root: walletDir,
    configFile: path.join(walletDir, "vite.config.ts"),
    envDir: false,
    mode: "ui-capture",
    cacheDir: path.join(walletDir, "node_modules/.vite-ui-capture"),
    logLevel: "warn",
    optimizeDeps: { entries: ["src/main.tsx", "src/dev/seedDemo.ts"] },
    server: {
      host: "127.0.0.1", port, strictPort: true, open: false,
      warmup: { clientFiles: ["./src/main.tsx", "./src/dev/seedDemo.ts"] },
    },
    plugins: [{
      name: "wallet-ui-capture",
      configResolved(config) {
        // Browser interception is the first guard; remove Vite's service proxies as well.
        config.server.proxy = {}
      },
      configureServer(vite) {
        vite.middlewares.use((req, res, next) => {
          const pathname = new URL(req.url, origin).pathname
          if (pathname === "/__ui-capture/profile.json") {
            res.setHeader("Content-Type", "application/json")
            res.end(JSON.stringify(captureProfile))
          } else if (pathname === "/__ui-capture/oxide.json") {
            res.setHeader("Content-Type", "application/json")
            res.end(JSON.stringify({ versions: { v5: { current: { timestamp: profile.versions["0.0.1"].oxide.expectedEntryTimestamp } } } }))
          } else if (pathname === "/svc" || pathname.startsWith("/svc/")) {
            res.statusCode = 503
            res.end("Service requests are disabled during UI capture")
          } else next()
        })
      },
    }],
  })
  try {
    await server.listen()
    return { server, origin }
  } catch (error) {
    await server.close()
    throw error
  }
}
