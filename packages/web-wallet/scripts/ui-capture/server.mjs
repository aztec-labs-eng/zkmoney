import path from "node:path"
import { fileURLToPath } from "node:url"
import { createServer } from "vite"
import { captureFixtures } from "./profile-fixture.mjs"
import { flowFixturePlugin } from "./flow-fixtures.mjs"

export const walletDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")

export const profile = captureFixtures("http://oxide.ui-capture.invalid/sandbox.json").profile

/** The index of every mock view, as links. */
export const VIEWS_PATH = "/__views"
const VIEWS_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <title>Mock views</title>
  </head>
  <body>
    <script type="module" src="/scripts/ui-capture/fixtures/views.ts"></script>
  </body>
</html>`

const ENTRIES = ["src/boot.tsx", "src/main.tsx", "src/walletBoot.tsx", "src/dev/seedDemo.ts"]

/**
 * Transforms every module the entries reach, through static and dynamic imports, before the server is handed out.
 * A fresh server otherwise compiles the app during its first page, which on a busy machine outlasts a step's timeout.
 * It costs more than that first page, so only a suite whose first page has a short timeout asks for it.
 * WebAssembly is fetched as an asset, never transformed.
 */
async function warmModuleGraph(client) {
  const seen = new Set()
  const visit = async (url) => {
    if (seen.has(url) || url.endsWith(".wasm")) return
    seen.add(url)
    await client.transformRequest(url)
    const module = await client.moduleGraph.getModuleByUrl(url)
    await Promise.all([...(module?.importedModules ?? [])].map((imported) => visit(imported.url)))
  }
  await Promise.all(ENTRIES.map((entry) => visit(`/${entry}`)))
}

export async function startCaptureServer(port, { warm = false } = {}) {
  // The capture process owns its environment. Never inherit network profiles or local .env files.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("VITE_") || key.startsWith("BASIC_AUTH_")) delete process.env[key]
  }
  const origin = `http://127.0.0.1:${port}`
  const { profile: captureProfile, manifest } = captureFixtures(`${origin}/__ui-capture/oxide.json`)
  Object.assign(process.env, {
    VITE_NETWORK: "sandbox",
    // The flat `/profiles/<id>.json` shape, so the wallet reads the features document beside it.
    VITE_CONFIG_PROFILE_URL: `${origin}/__ui-capture/profiles/${profile.profileId}.json`,
    VITE_CONFIG_EXPECTED_PROFILE_ID: profile.profileId,
    // The Card section shows only where a page has card ports, which only `?demo=card` gives.
    VITE_CARD_ENABLED: "true",
  })
  const server = await createServer({
    root: walletDir,
    configFile: path.join(walletDir, "vite.config.ts"),
    envDir: false,
    mode: "ui-capture",
    // A cache per port, as servers that run at once share the checkout. A cold server renames its bundle over
    // the cache's, and two bundles of the same dependencies can differ in a chunk's name: the server whose
    // bundle was replaced then asks for a chunk that is gone, and its page never loads.
    cacheDir: path.join(walletDir, `node_modules/.vite-ui-capture-${port}`),
    logLevel: "warn",
    // The entries start at the page's own, so the scan finds every dependency. Vite bundles them all again
    // for one it finds later, and reloads the page when that bundle differs.
    optimizeDeps: { entries: ENTRIES },
    server: {
      host: "127.0.0.1", port, strictPort: true, open: false,
      warmup: { clientFiles: ENTRIES.map((entry) => `./${entry}`) },
    },
    plugins: [flowFixturePlugin(walletDir), {
      name: "wallet-ui-capture",
      configResolved(config) {
        // Browser interception is the first guard; remove Vite's service proxies as well.
        config.server.proxy = {}
        // No hot updates: builds and other tests write to the checkout while a page is under test. Set here, as
        // Vite's merge with the config file drops a null.
        config.server.watch = null
      },
      configureServer(vite) {
        vite.middlewares.use((req, res, next) => {
          const pathname = new URL(req.url, origin).pathname
          if (pathname === VIEWS_PATH) {
            res.setHeader("Content-Type", "text/html")
            void vite.transformIndexHtml(VIEWS_PATH, VIEWS_HTML).then((html) => res.end(html), next)
          } else if (pathname === `/__ui-capture/profiles/${profile.profileId}.json`) {
            res.setHeader("Content-Type", "application/json")
            res.end(JSON.stringify(captureProfile))
          } else if (pathname === `/__ui-capture/features/${profile.profileId}.json`) {
            // Only the page's prefetch asks: the demo boot answers it from demo mode's own features.
            res.statusCode = 204
            res.end()
          } else if (pathname === "/__ui-capture/oxide.json") {
            res.setHeader("Content-Type", "application/json")
            res.end(JSON.stringify(manifest))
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
    if (warm) await warmModuleGraph(server.environments.client)
    return { server, origin }
  } catch (error) {
    await server.close()
    throw error
  }
}
