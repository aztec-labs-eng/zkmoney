// Puts the pinned bundle in dist/: kept when dist/ already holds it, else downloaded from the
// source-generations release. Exits 2 when the release has no asset for the pin.
//
// Env: GH_TOKEN, and GH_REPO outside a checkout of the repository.
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { dist, pinnedManifest, readBundle } from "./check.mjs"

const RELEASE = "source-generations"
const pin = pinnedManifest()

const held = () => {
  try {
    return readBundle()?.manifestSha256
  } catch {
    return undefined
  }
}

if (held() === pin) {
  console.error(`dist/ already holds the pinned bundle ${pin}`)
  process.exit(0)
}

const asset = `generation-v5-${pin}.tar.zst`
const work = mkdtempSync(path.join(tmpdir(), "generation-v5-"))
try {
  try {
    execFileSync("gh", ["release", "download", RELEASE, "--pattern", asset, "--dir", work], {
      stdio: ["ignore", "inherit", "pipe"],
    })
  } catch (err) {
    console.error(String(err.stderr ?? err))
    if (!existsSync(path.join(work, asset))) {
      console.error(`The ${RELEASE} release has no ${asset}`)
      process.exit(2)
    }
    throw err
  }
  const unpacked = path.join(work, "dist")
  mkdirSync(unpacked)
  execFileSync("tar", ["--zstd", "-xf", path.join(work, asset), "-C", unpacked])
  if (readBundle(unpacked)?.manifestSha256 !== pin)
    throw new Error(`${asset} does not hold the bundle with manifest ${pin}`)
  rmSync(dist, { recursive: true, force: true })
  cpSync(unpacked, dist, { recursive: true })
  console.error(`Fetched the pinned bundle ${pin}`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
