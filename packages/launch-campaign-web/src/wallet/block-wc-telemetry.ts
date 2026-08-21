// Blocks the WalletConnect / Reown requests that would leak the connected wallet address to
// third-party servers, so an address never leaves the browser:
//
//   * pulse.walletconnect.org  - AppKit + WC Core telemetry. The CONNECT_SUCCESS event (which
//     carries the address) is a MANDATORY_EVENT and fires even with `features.analytics: false`,
//     and WC Core posts its own batch telemetry.
//   * rpc.walletconnect.org    - AppKit's BlockchainApi (identity/ENS, balance, and history calls
//     put the address in the request path) and the default wagmi RPC transport (eth_getBalance /
//     ENS reads put it in the body).
//
// These reach the network via fetch and navigator.sendBeacon, so we intercept both. Everything
// else (the WC relay for connecting, verify, and the wallet explorer/config APIs) passes through,
// so connecting and signing still work. The trade-off: AppKit can't show an ENS name / avatar /
// balance, which this app doesn't use. The eligibility flow only connects + signs, deriving
// everything else client-side.

const BLOCKED_HOSTS = ["pulse.walletconnect.org", "rpc.walletconnect.org"]

export function isBlockedWcUrl(url: string): boolean {
  return BLOCKED_HOSTS.some((host) => url.includes(host))
}

function resolveUrl(input: unknown): string {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.href
  if (input instanceof Request) return input.url
  return ""
}

type FetchFn = typeof fetch

interface PatchScope {
  fetch: FetchFn
  navigator?: {
    sendBeacon?: (url: string | URL, data?: BodyInit | null) => boolean
  }
}

/** Patch a scope's fetch + sendBeacon to silently drop address-leaking requests. */
export function installWcBlock(scope: PatchScope): void {
  const originalFetch = scope.fetch.bind(scope)
  scope.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (isBlockedWcUrl(resolveUrl(input))) {
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    return originalFetch(input, init)
  }) as FetchFn

  const beacon = scope.navigator?.sendBeacon
  if (scope.navigator && typeof beacon === "function") {
    const originalSendBeacon = beacon.bind(scope.navigator)
    scope.navigator.sendBeacon = (url: string | URL, data?: BodyInit | null) => {
      if (isBlockedWcUrl(resolveUrl(url))) return true // report success, send nothing
      return originalSendBeacon(url, data)
    }
  }
}

declare global {
  interface Window {
    __wcTelemetryBlocked?: boolean
  }
}

// Install once, as early as the client bundle loads (imported from src/wallet/config.ts, which
// everything wallet-related goes through).
if (typeof window !== "undefined" && !window.__wcTelemetryBlocked) {
  window.__wcTelemetryBlocked = true
  installWcBlock(window as unknown as PatchScope)
}
