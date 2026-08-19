/** Public origin a shared tag resolves on — the Share @tag QR and both copy affordances encode it. */
export const PAYME_ORIGIN = "https://zk.money"

const TAG_RE = /^[a-z0-9_-]{1,64}$/i

/** Canonical pay-destination link for a tag (`https://zk.money/payme/<tag>`). */
export function payMeUrl(tag: string): string {
  return `${PAYME_ORIGIN}/payme/${encodeURIComponent(tag)}`
}

/** Display form shown on the QR card strip. */
export function fullTag(tag: string): string {
  return `${tag}.zk.money`
}

/**
 * Tag carried by a scanned QR payload. Accepts the /payme/<tag> URL on any origin (phone cameras
 * and the in-app scanner then agree), the bare `<tag>.zk.money` host form, and a plain @tag.
 * Anything else is null — the scanner surfaces the not-a-tag error.
 */
export function parseScannedTag(payload: string): string | null {
  const text = payload.trim()
  if (!text) return null
  const asTag = (raw: string) => (TAG_RE.test(raw) ? raw.toLowerCase() : null)
  if (text.startsWith("@")) return asTag(text.slice(1))
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    return null
  }
  const payme = url.pathname.match(/^\/payme\/([^/]+)\/?$/)
  if (payme) return asTag(decodeURIComponent(payme[1]!))
  const host = url.hostname.match(/^([a-z0-9_-]+)\.zk\.money$/i)
  if (host && (url.pathname === "/" || url.pathname === "")) return asTag(host[1]!)
  return null
}
