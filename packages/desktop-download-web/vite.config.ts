import { createHash } from "node:crypto"
import type { ServerResponse } from "node:http"
import react from "@vitejs/plugin-react-swc"
import { defineConfig, type Plugin } from "vite"

const MOCK_VERSION = "0.1.0"

/**
 * Advertised installer sizes (what the page displays). The placeholder bodies served on click are
 * a few lines of text — only their sha256 is real, so `shasum --check` passes against the mock
 * SHA256SUMS.
 */
const MOCK_INSTALLERS: Record<string, { kind: string; platform: string; size: number }> = {
  [`zk.money Desktop-${MOCK_VERSION}-arm64.dmg`]: {
    kind: "dmg",
    platform: "mac",
    size: 135_266_304,
  },
  [`zk.money Desktop Setup ${MOCK_VERSION}.exe`]: {
    kind: "nsis",
    platform: "windows",
    size: 118_489_088,
  },
  [`zk.money Desktop-${MOCK_VERSION}.AppImage`]: {
    kind: "AppImage",
    platform: "linux",
    size: 142_606_336,
  },
}

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.statusCode = status
  res.setHeader("Content-Type", type)
  res.setHeader("Cache-Control", "no-store")
  res.end(body)
}

/**
 * Dev-only stand-in for dl.zk.money so `pnpm dev` renders a populated page: serves a fake
 * latest.json (same shape as .github/scripts/desktop-latest-json.mjs emits), a matching
 * SHA256SUMS, and tiny placeholder "installers" so the buttons download something. `apply:
 * "serve"` keeps it out of the production build entirely; `src/latest.ts` only defaults to it
 * under `import.meta.env.DEV`.
 */
function mockDesktopCdn(): Plugin {
  const bodies = new Map(
    Object.keys(MOCK_INSTALLERS).map((name) => [
      name,
      `Placeholder installer for local development of the download page.\nReal builds come from the desktop-v* release workflow.\nFile: ${name}\n`,
    ]),
  )
  const sha256 = (name: string) => createHash("sha256").update(bodies.get(name)!).digest("hex")

  return {
    name: "mock-desktop-cdn",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__mock/desktop", (req, res) => {
        // connect strips the mount prefix; what's left is /latest.json or /<version>/<file>
        const path = decodeURIComponent((req.url ?? "").split("?")[0])
        const base = `http://${req.headers.host}/__mock/desktop/${MOCK_VERSION}`

        if (path === "/latest.json") {
          const platforms = Object.fromEntries(
            Object.entries(MOCK_INSTALLERS).map(([name, { kind, platform, size }]) => [
              platform,
              { kind, url: `${base}/${encodeURIComponent(name)}`, sha256: sha256(name), size },
            ]),
          )
          const manifest = {
            version: MOCK_VERSION,
            tag: `desktop-v${MOCK_VERSION}`,
            publishedAt: "2026-08-13T10:00:00Z",
            sha256sums: `${base}/SHA256SUMS`,
            platforms,
          }
          return send(res, 200, "application/json", JSON.stringify(manifest, null, 2))
        }

        if (path === `/${MOCK_VERSION}/SHA256SUMS`) {
          const lines = [...bodies.keys()].map((name) => `${sha256(name)}  ${name}`).join("\n")
          return send(res, 200, "text/plain", `${lines}\n`)
        }

        const name = path.startsWith(`/${MOCK_VERSION}/`)
          ? path.slice(`/${MOCK_VERSION}/`.length)
          : ""
        const body = bodies.get(name)
        if (body) {
          res.setHeader("Content-Disposition", `attachment; filename="${name}"`)
          return send(res, 200, "application/octet-stream", body)
        }

        send(res, 404, "text/plain", "not found")
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), mockDesktopCdn()],
})
