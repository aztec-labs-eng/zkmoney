/**
 * The invoice's signing key, published to the one place `mail-core` looks.
 *
 * The corpus key signs synthetic mail and is in nobody's DNS, so the reference verifier's
 * DNS-over-HTTPS lookup is answered here and nowhere else. Every other request falls through to the
 * real `fetch`, because the run talks HTTP to its own servers over the same global.
 */

const DOH_HOST = "dns.google"

export interface PublishedKey {
  domain: string
  selector: string
  spki: string
}

export interface StubbedDns {
  /** How many lookups the reference made, so the run can show the stub answered them. */
  lookups: () => number
  restore: () => void
}

export function publishKeys(keys: PublishedKey[]): StubbedDns {
  const published = new Map(keys.map((k) => [`${k.selector}._domainkey.${k.domain}`, k.spki]))
  const original = globalThis.fetch
  let lookups = 0

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    if (url.hostname !== DOH_HOST) return original(input as never, init)
    lookups++
    const p = published.get(url.searchParams.get("name") ?? "")
    return {
      ok: true,
      json: async () => ({ Answer: p ? [{ data: `"v=DKIM1; k=rsa; p=${p}"` }] : [] }),
    }
  }) as typeof fetch

  return { lookups: () => lookups, restore: () => void (globalThis.fetch = original) }
}
