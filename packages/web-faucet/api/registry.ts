// Resolves the live L1 USDC address from the address registry, then validates
// it against a code-pinned allowlist (defense-in-depth against DNS/CDN
// compromise of addresses.dev.zk.money). No cache — two HTTPS GETs per mint.

const BASE = "https://addresses.dev.zk.money"
const LATEST_URL = `${BASE}/addresses/latest.json`

// Permitted L1 token contracts. The registry is authoritative for *which*
// address to mint into; this allowlist is the integrity guard. A legitimate
// token rotation requires adding the new address here in the same commit that
// publishes the new registry version, then redeploying.
const ALLOWED_L1_TOKENS = new Set(
  [
    "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b", // Sepolia USDC (registry seed)
  ].map((a) => a.toLowerCase()),
)

// Intentionally accepts only stable numeric versions like "0.0.1".
// Pre-release shapes such as "0.0.1-rc.1" are rejected — the dev registry only
// publishes stable versions; loosening this regex also loosens the
// path-traversal guard against inputs like "../x", so don't.
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/
const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/

async function fetchJson<T>(url: string, label: string): Promise<T> {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`${label} fetch failed: HTTP ${response.status}`)
  }
  try {
    return (await response.json()) as T
  } catch {
    throw new Error(`${label} returned malformed JSON`)
  }
}

export async function resolveTokenAddress(): Promise<`0x${string}`> {
  const latest = await fetchJson<{ version?: unknown }>(LATEST_URL, "latest.json")
  if (typeof latest.version !== "string" || !VERSION_PATTERN.test(latest.version)) {
    throw new Error(`registry latest.json version is missing or malformed: ${latest.version}`)
  }
  const version = latest.version

  const versioned = await fetchJson<{
    l1Addresses?: { testnet?: { token?: unknown } }
  }>(`${BASE}/addresses/${version}.json`, `registry ${version}.json`)

  const token = versioned.l1Addresses?.testnet?.token
  if (typeof token !== "string" || !ADDRESS_PATTERN.test(token)) {
    throw new Error(`registry ${version}.json missing l1Addresses.testnet.token`)
  }

  const normalized = token.toLowerCase()
  if (!ALLOWED_L1_TOKENS.has(normalized)) {
    throw new Error(`unrecognised L1 token from registry: ${token}`)
  }

  return normalized as `0x${string}`
}
