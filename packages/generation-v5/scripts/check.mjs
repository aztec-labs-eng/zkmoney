// Checks a bundle: each file against the manifest. Run as a script, it checks dist/ and fails
// when it holds none.
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

export const dist = path.join(pkg, "dist")

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex")

/**
 * The bundle at `dir`: its files by served path, and its wallet commit. Undefined when `dir`
 * holds no bundle. Throws on a file that does not match the manifest.
 */
export function readBundle(dir = dist) {
  const manifestFile = path.join(dir, "manifest.json")
  if (!existsSync(manifestFile)) return undefined
  const { files, walletCommit } = JSON.parse(readFileSync(manifestFile, "utf8"))
  const out = new Map([["manifest.json", manifestFile]])
  for (const [name, digest] of Object.entries(files)) {
    const file = path.join(dir, name)
    if (sha256(file) !== digest)
      throw new Error(`${file} does not match its bundle manifest; rebuild the generation`)
    out.set(name, file)
  }
  return { files: out, walletCommit }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bundle = readBundle()
  if (!bundle) throw new Error(`No bundle at ${dist}`)
  console.error(`The bundle at ${dist} matches its manifest`)
}
