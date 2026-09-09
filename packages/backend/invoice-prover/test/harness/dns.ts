/**
 * The corpus's keys, published to the two places that ask for one.
 *
 * The reference verifier fetches over DNS-over-HTTPS, so `fetch` is stubbed for exactly the
 * selectors the corpus publishes; anything else resolves to no key, which is what "selector not in
 * DNS" is supposed to mean. Requests that are not DNS lookups fall through to the real `fetch`, so
 * a route suite can still talk to its own server. The prover's own key lookup is injected rather
 * than stubbed, so a suite can see which of the two was asked.
 */

import type { KeyResolver } from "../../src/witness/build.js"
import { allVectors, type Vector } from "./vectors.js"

const DOH_HOST = "dns.google"

const nameOf = (domain: string, selector: string) => `${selector}._domainkey.${domain}`

export interface PublishedKey {
  domain: string
  selector: string
  spki: string
}

export interface CorpusDns {
  resolveKey: KeyResolver
  /** How many DNS lookups the reference made, so a suite can prove the stub answered them. */
  lookups: () => number
  restore: () => void
}

/**
 * Publish the corpus keys, plus any extra a suite signed a message with.
 */
export function withCorpusDns(
  extra: PublishedKey[] = [],
  vectors: Vector[] = allVectors(),
): CorpusDns {
  const published = new Map<string, string>()
  for (const v of vectors) {
    for (const s of v.signatures) {
      published.set(nameOf(s.signingDomain, s.selector), v.publicKey.spki)
    }
  }
  for (const e of extra) published.set(nameOf(e.domain, e.selector), e.spki)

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

  return {
    resolveKey: async (domain, selector) => published.get(nameOf(domain, selector)) ?? null,
    lookups: () => lookups,
    restore: () => {
      globalThis.fetch = original
    },
  }
}
