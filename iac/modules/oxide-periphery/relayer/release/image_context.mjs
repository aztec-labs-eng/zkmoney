// Assembles the build context of aztec-relay's release image. Its Dockerfile takes aztec-relay's packages beside
// its own Oxide submodule. Here they are built against vendor/oxide at the same commit, so the context takes
// Oxide's files from there.
import { cpSync, globSync, mkdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const OXIDE = "yarn-project/vendor/oxide/"

// Copies what the Dockerfile's ignore file allows into `out`. An entry that matches nothing fails, so the image
// never lacks a package the Dockerfile expects.
export function assembleContext({ dockerignore, aztecRelay, oxide, out }) {
  const lines = readFileSync(dockerignore, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
  if (lines[0] !== "*") throw new Error(`${dockerignore} must start by ignoring everything`)
  for (const line of lines.slice(1)) {
    if (!/^!\/[A-Za-z0-9._*/-]+$/.test(line)) {
      throw new Error(`${dockerignore} has a line this build cannot follow: ${line}`)
    }
    const pattern = line.slice(2).replace(/\/$/, "")
    const fromOxide = pattern.startsWith(OXIDE)
    const root = fromOxide ? oxide : aztecRelay
    const matches = globSync(fromOxide ? pattern.slice(OXIDE.length) : pattern, { cwd: root })
    if (matches.length === 0) throw new Error(`${line} matches nothing in ${root}`)
    for (const match of matches) {
      const target = join(out, fromOxide ? OXIDE : "", match)
      mkdirSync(dirname(target), { recursive: true })
      cpSync(join(root, match), target, { recursive: true })
    }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [dockerignore, aztecRelay, oxide, out] = process.argv.slice(2)
  if (!out) {
    console.error("usage: image_context.mjs DOCKERIGNORE AZTEC_RELAY_DIR OXIDE_DIR OUT_DIR")
    process.exit(2)
  }
  assembleContext({ dockerignore, aztecRelay, oxide, out })
}
