import { getAddress, zeroAddress } from "viem"
import { VERIFIED_DONATION_RECIPIENTS } from "./verifiedRecipients.js"

export interface DonationLink {
  recipient: `0x${string}`
  title: string
  terms?: string
  verified?: true
}

export const MAX_DONATION_TITLE_BYTES = 31
export const MAX_DONATION_TERMS_BYTES = 300

const utf8 = new TextEncoder()
const CONTROL = /[\p{Cc}\p{Cf}]/u

export function donationTitle(text: string): string | undefined {
  if (!text || text !== text.trim() || CONTROL.test(text)) return undefined
  return utf8.encode(text).length <= MAX_DONATION_TITLE_BYTES ? text : undefined
}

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

function donationRecipient(address: string): `0x${string}` | undefined {
  try {
    const checked = getAddress(address)
    return checked === zeroAddress ? undefined : checked
  } catch {
    return undefined
  }
}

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

export function donationQuery(link: DonationLink): URLSearchParams {
  const query = new URLSearchParams({ to: link.recipient, title: link.title })
  if (link.terms) query.set("terms", link.terms)
  if (link.verified) query.delete("terms")
  return query
}
