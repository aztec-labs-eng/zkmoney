// Checks a bundle against its pin: the manifest's sha256 against pin.json, and each file against
// the manifest. Run as a script, it checks dist/ and fails on an unpinned bundle.
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

export const dist = path.join(pkg, "dist")

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex")

/** The manifest sha256 that pin.json names. */
export const pinnedManifest = () =>
  JSON.parse(readFileSync(path.join(pkg, "pin.json"), "utf8")).manifestSha256

/**
 * The bundle at `dir`: its files by served path, and its manifest digest. Undefined when `dir`
 * holds no bundle. Throws on a file that does not match the manifest.
 */
export function readBundle(dir = dist) {
  const manifestFile = path.join(dir, "manifest.json")
  if (!existsSync(manifestFile)) return undefined
  const { files } = JSON.parse(readFileSync(manifestFile, "utf8"))
  const out = new Map([["manifest.json", manifestFile]])
  for (const [name, digest] of Object.entries(files)) {
    const file = path.join(dir, name)
    if (sha256(file) !== digest)
      throw new Error(`${file} does not match its bundle manifest; rebuild the generation`)
    out.set(name, file)
  }
  return { files: out, manifestSha256: sha256(manifestFile) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bundle = readBundle()
  if (!bundle) throw new Error(`No bundle at ${dist}`)
  if (bundle.manifestSha256 !== pinnedManifest())
    throw new Error(
      `The bundle's manifest is ${bundle.manifestSha256}, but pin.json names ${pinnedManifest()}. ` +
        "Set pin.json to the new digest if the change is intended.",
    )
  console.error(`The bundle at ${dist} matches its pin`)
}
