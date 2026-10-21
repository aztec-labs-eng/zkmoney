import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import type { Plugin } from "vite"

/** Each source generation's bundle, served at `generations/v<major>/`. */
const GENERATIONS = [{ major: "5", dist: path.resolve(__dirname, "../generation-v5/dist") }]

const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript",
  ".wasm": "application/wasm",
  ".json": "application/json",
}

/** The bundle's files by served path, checked against the digests its build recorded. */
function bundleFiles(dist: string): Map<string, string> | undefined {
  const manifestFile = path.join(dist, "manifest.json")
  if (!existsSync(manifestFile)) return undefined
  const { files } = JSON.parse(readFileSync(manifestFile, "utf8")) as {
    files: Record<string, string>
  }
  const out = new Map([["manifest.json", manifestFile]])
  for (const [name, digest] of Object.entries(files)) {
    const file = path.join(dist, name)
    if (createHash("sha256").update(readFileSync(file)).digest("hex") !== digest)
      throw new Error(`${file} does not match its bundle manifest; rebuild the generation`)
    out.set(name, file)
  }
  return out
}

/**
 * Emits and serves the source generation bundles. A build without one cannot read that
 * generation's rollup; `REQUIRE_SOURCE_GENERATIONS=true` makes that a build failure.
 */
export function sourceGenerations(): Plugin {
  const load = () =>
    GENERATIONS.flatMap(({ major, dist }) => {
      const files = bundleFiles(dist)
      if (files) return [{ major, files }]
      const missing = `The Aztec v${major} source generation is not built at ${dist}`
      if (process.env.REQUIRE_SOURCE_GENERATIONS === "true") throw new Error(missing)
      console.warn(`${missing}: this build cannot read Aztec v${major} rollups`)
      return []
    })
  return {
    name: "obsidion-source-generations",
    configureServer(server) {
      const bundles = load()
      server.middlewares.use((req, res, next) => {
        const match = /^\/generations\/v(\d+)\/([^?]+)/.exec(req.url ?? "")
        const file = match && bundles.find((b) => b.major === match[1])?.files.get(match[2]!)
        if (!file) return next()
        // The page's cross-origin isolation refuses a worker served without it.
        for (const [name, value] of Object.entries(server.config.server.headers ?? {}))
          res.setHeader(name, value as string)
        res.setHeader(
          "Content-Type",
          CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream",
        )
        res.end(readFileSync(file))
      })
    },
    generateBundle() {
      for (const { major, files } of load())
        for (const [name, file] of files)
          this.emitFile({
            type: "asset",
            fileName: `generations/v${major}/${name}`,
            source: readFileSync(file),
          })
    },
  }
}
