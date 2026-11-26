// A donation link carries its donation in its query: `?to=<address>&title=<title>[&terms=<url>]`.
// Nothing binds a link to its recipient, so only an address zk.money has verified gets its own title
// and terms (verifiedRecipients.ts); any other link is shown as unverified.

import { getAddress, zeroAddress } from "viem"
import { VERIFIED_DONATION_RECIPIENTS } from "./verifiedRecipients.js"

/** What a donation link opens: the Ethereum address that receives, its title and its terms page. */
export interface DonationLink {
  recipient: `0x${string}`
  title: string
  /** An https URL. */
  terms?: string
  /** zk.money verified the address, and the title and terms are its own, not the URL's. */
  verified?: true
}

export const MAX_DONATION_TITLE_BYTES = 31
export const MAX_DONATION_TERMS_BYTES = 300

const utf8 = new TextEncoder()
// Control and format characters, bidi overrides and zero-width ones among them.
const CONTROL = /[\p{Cc}\p{Cf}]/u

/** The title as a link carries it, or undefined when it is empty, padded, too long or has control or format characters. */
export function donationTitle(text: string): string | undefined {
  if (!text || text !== text.trim() || CONTROL.test(text)) return undefined
  return utf8.encode(text).length <= MAX_DONATION_TITLE_BYTES ? text : undefined
}

/** An https URL with no credentials and within the cap, as the link carries it; undefined otherwise. */
export function donationTermsUrl(text: string): string | undefined {
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return undefined
  }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) return undefined
  return utf8.encode(url.href).length <= MAX_DONATION_TERMS_BYTES ? url.href : undefined
}

/** The recipient checksummed, or undefined for a malformed or zero address. */
function donationRecipient(address: string): `0x${string}` | undefined {
  try {
    const checked = getAddress(address)
    return checked === zeroAddress ? undefined : checked
  } catch {
    return undefined
  }
}

/**
 * The donation a link's query names: a verified address's own title and terms, or else the URL's.
 * Undefined when the address, or an unverified link's title, is missing or invalid. Invalid terms
 * are dropped.
 */
export function donationFromQuery(query: URLSearchParams): DonationLink | undefined {
  const recipient = donationRecipient(query.get("to") ?? "")
  if (!recipient) return undefined
  const verified = VERIFIED_DONATION_RECIPIENTS[recipient]
  if (verified) return { recipient, ...verified, verified: true }
  const title = donationTitle(query.get("title") ?? "")
  if (title === undefined) return undefined
  const terms = donationTermsUrl(query.get("terms") ?? "")
  return { recipient, title, ...(terms ? { terms } : {}) }
}

/** The query a link to `link` carries. */
export function donationQuery(link: DonationLink): URLSearchParams {
  const query = new URLSearchParams({ to: link.recipient, title: link.title })
  if (link.terms) query.set("terms", link.terms)
  // A verified link's title and terms come from the list, not the URL.
  if (link.verified) query.delete("terms")
  return query
}
