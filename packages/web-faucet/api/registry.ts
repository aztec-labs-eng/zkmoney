// Resolves the live L1 USDC address from the address registry. The registry is
// the source of truth, so the faucet auto-tracks oxide address rotations with
// no redeploy — we validate the registry's *shape* (version + address format),
// not a pinned address. No cache — two HTTPS GETs per mint.

const BASE = "https://addresses.dev.zk.money"
const LATEST_URL = `${BASE}/addresses/latest.json`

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

  return token.toLowerCase() as `0x${string}`
}
