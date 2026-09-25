/** Where the wallet lives. Dependency-free, so the key frame and the build config can take it. */

export const DEFAULT_WALLET_URL = "http://localhost:5173"

export function walletBaseUrl(): string {
  return (import.meta.env.VITE_WALLET_URL || DEFAULT_WALLET_URL).replace(/\/$/, "")
}

/**
 * The wallet URL's origin, once it has passed the rule for a recipient of key material: https, or
 * http://localhost for a local pair. A plain-http or opaque ("null") origin is refused.
 */
export function walletOriginFrom(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`VITE_WALLET_URL is not a URL: ${url}`)
  }
  const local = parsed.protocol === "http:" && parsed.hostname === "localhost"
  if (parsed.protocol !== "https:" && !local) {
    throw new Error(`VITE_WALLET_URL must be https (http://localhost for a local pair), got ${url}`)
  }
  return parsed.origin
}

/** The one origin the key frame posts to. */
export function walletOrigin(): string {
  return walletOriginFrom(walletBaseUrl())
}
