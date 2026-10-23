// Checks a bundle: each file against the manifest, and its protocol against the boundary's. Run as
// a script, it checks dist/ and fails when it holds none.
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const pkg = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

export const dist = path.join(pkg, "dist")

/** The boundary to a source generation. The bundle compiles against a copy of it. */
export const boundaryFile = path.resolve(pkg, "../core/src/types/sourceGeneration.ts")

/** The `SOURCE_GENERATION_PROTOCOL` that this checkout's boundary declares. */
export const protocol = (() => {
  const value = Number(
    /SOURCE_GENERATION_PROTOCOL = (\d+)/.exec(readFileSync(boundaryFile, "utf8"))?.[1],
  )
  if (!value) throw new Error(`No SOURCE_GENERATION_PROTOCOL in ${boundaryFile}`)
  return value
})()

const { walletCommit: pinnedCommit } = JSON.parse(
  readFileSync(path.join(pkg, "source.json"), "utf8"),
)

/**
 * The name of the published bundle of the pinned wallet commit. The adapter can change the bundle
 * at one wallet commit, so the name also holds the protocol.
 */
export const assetName = `generation-v5-${pinnedCommit}-protocol-${protocol}.tar.zst`

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex")

/**
 * The bundle at `dir`: its files by served path, its wallet commit, and its protocol. Undefined
 * when `dir` holds no bundle. Throws on a file that does not match the manifest.
 */
export function readBundle(dir = dist) {
  const manifestFile = path.join(dir, "manifest.json")
  if (!existsSync(manifestFile)) return undefined
  const { files, walletCommit, protocol } = JSON.parse(readFileSync(manifestFile, "utf8"))
  const out = new Map([["manifest.json", manifestFile]])
  for (const [name, digest] of Object.entries(files)) {
    const file = path.join(dir, name)
    if (sha256(file) !== digest)
      throw new Error(`${file} does not match its bundle manifest; rebuild the generation`)
    out.set(name, file)
  }
  return { files: out, walletCommit, protocol }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bundle = readBundle()
  if (!bundle) throw new Error(`No bundle at ${dist}`)
  if (bundle.protocol !== protocol)
    throw new Error(
      `The bundle at ${dist} speaks protocol ${bundle.protocol}, not ${protocol}; rebuild the generation`,
    )
  if (bundle.walletCommit !== pinnedCommit)
    throw new Error(
      `The bundle at ${dist} is built from ${bundle.walletCommit}, not the pinned ${pinnedCommit}`,
    )
  console.error(`The bundle at ${dist} matches its manifest`)
}
