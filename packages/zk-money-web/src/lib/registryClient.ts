// Resolves the live bridged-token address from the address registry. The
// registry is the source of truth, so the page auto-tracks token rotations with
// no redeploy — we validate the registry's *shape* (version + address format),
// not a pinned address.
//
// Adapted from `packages/web-faucet/api/registry.ts` (NOT a verbatim mirror):
// that precedent hardcodes `addresses.dev.zk.money` and `l1Addresses.testnet`.
// Here the base URL and network key are parameters so dev/testnet and a future
// apex/mainnet share one code path. The version-regex + address-format guards
// are the directly-reused part.

// Stable numeric versions only (e.g. "0.0.1"). This also guards against
// path-traversal inputs like "../x" in the {version}.json fetch — do not loosen.
export const VERSION_PATTERN = /^\d+\.\d+\.\d+$/
const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/

async function fetchJson<T>(url: string, label: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store" })
  if (!response.ok) {
    throw new Error(`${label} fetch failed: HTTP ${response.status}`)
  }
  try {
    return (await response.json()) as T
  } catch {
    throw new Error(`${label} returned malformed JSON`)
  }
}

export async function resolveTokenAddress(
  baseUrl: string,
  network: string,
): Promise<`0x${string}`> {
  const base = baseUrl.replace(/\/$/, "")

  const latest = await fetchJson<{ version?: unknown }>(
    `${base}/addresses/latest.json`,
    "latest.json",
  )
  if (typeof latest.version !== "string" || !VERSION_PATTERN.test(latest.version)) {
    throw new Error(`registry latest.json version is missing or malformed: ${latest.version}`)
  }
  const version = latest.version

  const versioned = await fetchJson<{
    l1Addresses?: Record<string, { token?: unknown } | undefined>
  }>(`${base}/addresses/${version}.json`, `registry ${version}.json`)

  const token = versioned.l1Addresses?.[network]?.token
  if (typeof token !== "string" || !ADDRESS_PATTERN.test(token)) {
    throw new Error(`registry ${version}.json missing l1Addresses.${network}.token`)
  }

  return token.toLowerCase() as `0x${string}`
}
