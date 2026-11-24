// A donation link's locator payload: format ‖ recipient ‖ title length ‖ title ‖ terms length ‖ terms.
// Each field fits the log's capacity at its cap, so any valid link seals.

import { bytesToHex, getAddress, hexToBytes, zeroAddress } from "viem"

/** What a donation link opens: the Ethereum address that receives, its title and its terms page. */
export interface DonationLink {
  recipient: `0x${string}`
  title: string
  /** An https URL. */
  terms?: string
}

const FORMAT = 1
const ADDRESS_BYTES = 20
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

/** An https URL with no credentials that fits the payload, as the link carries it; undefined otherwise. */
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

export function encodeDonationLocatorPayload(link: DonationLink): Uint8Array {
  const recipient = donationRecipient(link.recipient)
  const title = donationTitle(link.title)
  const terms = link.terms === undefined ? "" : donationTermsUrl(link.terms)
  if (!recipient) throw new Error("a donation link pays a nonzero Ethereum address")
  if (title === undefined) throw new Error("invalid donation link title")
  if (terms === undefined) throw new Error("donation link terms must be an https URL")
  const titleBytes = utf8.encode(title)
  const termsBytes = utf8.encode(terms)
  const out = new Uint8Array(1 + ADDRESS_BYTES + 1 + titleBytes.length + 2 + termsBytes.length)
  out[0] = FORMAT
  out.set(hexToBytes(recipient), 1)
  let at = 1 + ADDRESS_BYTES
  out[at++] = titleBytes.length
  out.set(titleBytes, at)
  at += titleBytes.length
  new DataView(out.buffer).setUint16(at, termsBytes.length)
  out.set(termsBytes, at + 2)
  return out
}

/** Throws on a malformed payload; terms that are not a valid https URL are dropped. */
export function decodeDonationLocatorPayload(bytes: Uint8Array): DonationLink {
  const fail = () => new Error("Invalid donation link")
  if (bytes.length < 1 + ADDRESS_BYTES + 1 + 2 || bytes[0] !== FORMAT) throw fail()
  const recipient = donationRecipient(bytesToHex(bytes.subarray(1, 1 + ADDRESS_BYTES)))
  let at = 1 + ADDRESS_BYTES
  const titleLength = bytes[at++]!
  if (titleLength > MAX_DONATION_TITLE_BYTES || at + titleLength + 2 > bytes.length) throw fail()
  const title = decodeUtf8(bytes.subarray(at, at + titleLength))
  at += titleLength
  const termsLength = new DataView(bytes.buffer, bytes.byteOffset).getUint16(at)
  at += 2
  if (at + termsLength !== bytes.length) throw fail()
  const valid = title === undefined ? undefined : donationTitle(title)
  if (!recipient || valid === undefined) throw fail()
  const text = termsLength > 0 ? decodeUtf8(bytes.subarray(at)) : undefined
  const terms = text === undefined ? undefined : donationTermsUrl(text)
  return { recipient, title: valid, ...(terms ? { terms } : {}) }
}

/** The first of `payloads` that decodes, or undefined when none does. */
export function firstDonation(payloads: Iterable<Uint8Array>): DonationLink | undefined {
  for (const bytes of payloads) {
    try {
      return decodeDonationLocatorPayload(bytes)
    } catch {
      continue
    }
  }
  return undefined
}

function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return undefined
  }
}
