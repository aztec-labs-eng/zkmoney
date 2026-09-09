/**
 * Recognising a gateway that re-serialised the message rather than relaying it.
 *
 * The two failures look identical from the outside — a hash that does not match — and only one of
 * them is about the message. A gateway that decodes the whole thing and writes it out again
 * destroys the signed octets in both the header block and the body, so no reconstruction can
 * recover them and no signature can ever be checked again.
 *
 * The fingerprint is a receiver-generated header carrying RFC 2047 encoded words. `Received`,
 * `Authentication-Results` and `ARC-Authentication-Results` are written by the receiving MTA as
 * plain ASCII and have no encoded-word form; a relay that prepends its own trace leaves earlier
 * ones untouched. Finding one encoded means something parsed the entire block and re-emitted it,
 * guessing at charsets for fields it did not recognise.
 *
 * Keyed on that rather than on a MIME boundary: nodemailer's boundary is also what a sender using
 * nodemailer produces, so it identifies a library, not an edit.
 */

import type { RawHeader } from "./message"

const RECEIVER_WRITTEN = new Set(["authentication-results", "arc-authentication-results", "received"])

/** An RFC 2047 encoded word. */
const ENCODED_WORD = /=\?[^?]+\?[BbQq]\?[^?]*\?=/

export function wasRebuilt(headers: readonly RawHeader[]): boolean {
  return headers.some((h) => RECEIVER_WRITTEN.has(h.lowerName) && ENCODED_WORD.test(h.value))
}
