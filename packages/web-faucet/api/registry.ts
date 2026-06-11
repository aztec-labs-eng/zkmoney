// Resolves the live L1 USDC address straight from oxide's hosted env-registry
// manifest — the same source the wallet runtime consumes. Reading it directly
// (instead of the synced address-registry file) means the faucet auto-tracks
// oxide token rotations with no redeploy and no dependency on the
// sync-from-oxide script. We validate the manifest's *shape* (stream presence
// + address format), not a pinned address. No cache — one HTTPS GET per mint.
//
// Keep MANIFEST_URL/VERSION in lockstep with OXIDE_ENV_PROFILES in
// packages/core/src/constants — this package is deliberately standalone
// (Vercel function, zero workspace deps), so the values are mirrored here,
// not imported.

const MANIFEST_URL = "https://d1162cdsa8f9md.cloudfront.net/dev.json"
const VERSION = "v4"

const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/

export async function resolveTokenAddress(): Promise<`0x${string}`> {
  const response = await fetch(MANIFEST_URL)
  if (!response.ok) {
    throw new Error(`oxide manifest fetch failed: HTTP ${response.status}`)
  }

  let manifest: { versions?: Record<string, { current?: { token?: unknown } }> }
  try {
    manifest = (await response.json()) as typeof manifest
  } catch {
    throw new Error("oxide manifest returned malformed JSON")
  }

  const token = manifest.versions?.[VERSION]?.current?.token
  if (typeof token !== "string" || !ADDRESS_PATTERN.test(token)) {
    throw new Error(`oxide manifest missing versions.${VERSION}.current.token`)
  }

  return token.toLowerCase() as `0x${string}`
}
