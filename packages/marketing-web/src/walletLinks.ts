const WALLET_HOST = "wallet.zk.money"

/**
 * A wallet link carrying what the wallet attributes the visit from: this page's utm_* tags, and
 * without a utm_source the referrer's host as `ref`, since the click makes this page the wallet's
 * referrer. Mirrors paylink-web's hop.
 */
export function walletHref(href: string, search: string, referrer: string): string {
  const url = new URL(href)
  if (url.hostname !== WALLET_HOST) return href
  const page = new URLSearchParams(search)
  for (const [name, value] of page) if (name.startsWith("utm_")) url.searchParams.set(name, value)
  if (!page.has("utm_source") && referrer) {
    try {
      url.searchParams.set("ref", new URL(referrer).hostname)
    } catch {
      // An unparseable referrer is no referrer.
    }
  }
  return url.toString()
}
