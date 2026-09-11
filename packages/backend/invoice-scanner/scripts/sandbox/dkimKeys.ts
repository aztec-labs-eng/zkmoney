/**
 * DKIM key records answered from a file, at the one place mail-core looks: the DNS-over-HTTPS
 * resolver. Every other request falls through to the real fetch. The same seam as
 * `scripts/e2e/dns.ts`, over whole records, because the corpus key that signs the demo invoice is
 * in nobody's DNS.
 */

const DOH_HOST = "dns.google"

export function publishKeyRecords(records: Record<string, string>): () => void {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname !== DOH_HOST) return original(input as never, init)
    const name = url.searchParams.get("name") ?? ""
    const text = records[name]
    const body =
      text === undefined
        ? { Status: 3 }
        : { Status: 0, AD: false, Answer: [{ name, type: 16, data: `"${text}"` }] }
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })
  }) as typeof fetch
  return () => void (globalThis.fetch = original)
}
