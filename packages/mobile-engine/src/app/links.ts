import { parseConnectLink, parsePayLink } from "@obsidion/front-core"
import type { OpenedLink } from "../protocol"

/** The pages a paylink and a request open on: the wallet host's, and the apex's short ones. */
const PAYLINK_PAGES = ["/link", "/p"]
const REQUEST_PAGES = ["/request", "/r"]
/** The registrable domain the wallet's link parsers anchor on. */
const ZK_MONEY = /^(?:[a-z0-9-]+\.)*zk\.money$/

/**
 * What a link that opened the app is. It never throws, so no failure carries the link's text out
 * of the page. It does not decode the fragment: the screen that opens the link reads that.
 */
export function classifyLink(text: string): OpenedLink {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return { kind: "unknown" }
  }
  if (url.protocol !== "https:" || !ZK_MONEY.test(url.hostname)) return { kind: "unknown" }
  // The parsers refuse a query, which on these pages carries attribution alone.
  const bare = url.origin + url.pathname + url.hash
  if (parseConnectLink(bare)) return { kind: "connect" }
  if (parsePayLink(bare)) return { kind: "request" }
  if (url.hash.length < 2) return { kind: "unknown" }
  if (PAYLINK_PAGES.includes(url.pathname)) return { kind: "paylink" }
  if (REQUEST_PAGES.includes(url.pathname)) return { kind: "request" }
  return { kind: "unknown" }
}
