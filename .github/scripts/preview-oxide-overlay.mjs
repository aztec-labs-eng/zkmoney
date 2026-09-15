// Serve the preview's config profile and oxide manifest from the preview's own origin, with the
// overlay's fields merged into the manifest entry the profile pins. Lets a PR preview run against a
// manifest field the published manifest does not carry yet (a SwapEscrowFactory on testnet) without
// touching oxide's registry or the published profile.
//
// Usage: node preview-oxide-overlay.mjs <profile url or path> <overlay.json> <preview origin> <dist dir>
// Writes <dist>/preview/profile.json and <dist>/preview/oxide-manifest.json.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const [profileSource, overlayPath, origin, dist] = process.argv.slice(2)
if (!profileSource || !overlayPath || !origin || !dist) {
  console.error(
    "usage: preview-oxide-overlay.mjs <profile url|path> <overlay.json> <preview origin> <dist>",
  )
  process.exit(2)
}

async function load(source, what) {
  if (!/^https?:\/\//.test(source)) return JSON.parse(readFileSync(source, "utf8"))
  const response = await fetch(source)
  if (!response.ok) throw new Error(`${what}: HTTP ${response.status} (${source})`)
  return response.json()
}

const overlay = JSON.parse(readFileSync(overlayPath, "utf8"))
for (const [key, value] of Object.entries(overlay)) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value) || /^0x0{40}$/.test(value)) {
    throw new Error(`overlay ${key} must be a non-zero 20-byte hex address`)
  }
}

const profile = await load(profileSource, "config profile")
const version = profile.versions?.[profile.current]
if (!version?.oxide?.manifestUrl || !version.oxide.portal) {
  throw new Error(
    `profile ${profile.profileId} names no oxide manifest and portal in version ${profile.current}`,
  )
}
const manifest = await load(version.oxide.manifestUrl, "oxide manifest")
const portal = String(version.oxide.portal).toLowerCase()
const entry = manifest.deployments?.find((d) => String(d.portal).toLowerCase() === portal)
if (!entry) throw new Error(`manifest has no entry for portal ${version.oxide.portal}`)
Object.assign(entry, overlay)

version.oxide.manifestUrl = `${origin.replace(/\/$/, "")}/preview/oxide-manifest.json`
const out = join(dist, "preview")
mkdirSync(out, { recursive: true })
writeFileSync(join(out, "oxide-manifest.json"), JSON.stringify(manifest, null, 2) + "\n")
writeFileSync(join(out, "profile.json"), JSON.stringify(profile, null, 2) + "\n")
console.log(
  `preview overlay: ${profile.profileId} ${profile.current} entry ${
    entry.label ?? entry.portal
  } += ${Object.keys(overlay).join(", ")}`,
)
