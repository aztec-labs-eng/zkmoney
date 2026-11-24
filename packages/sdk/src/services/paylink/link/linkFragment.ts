// A short link's fragment: its kind, then its 16-byte seed, base64url. Free of every Aztec and
// contracts import, so a reader that only parses a link loads none of them.

import { Buffer } from "buffer"

export const LINK_SEED_BYTES = 16

// Frozen 4-byte ASCII selectors ("LKSE" / "LKTG"). Changing one strands every link minted under it.
export const SECRET_SEPARATOR = 0x4c4b5345
export const TAG_SEPARATOR = 0x4c4b5447

/** What a link opens. Mixed into the secret, the cipher key and the signature. */
export enum LinkKind {
  Paylink = 1,
  Request = 2,
  Donation = 3,
}

// Spelled out: the browser Buffer polyfill has no "base64url" encoding.
export function bytesToBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}

export function base64UrlToBytes(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64"))
}

/** The fragment a short link carries: its kind, then its seed. */
export function encodeLinkFragment(kind: LinkKind, seed: Uint8Array): string {
  if (seed.length !== LINK_SEED_BYTES) throw new Error(`a link seed is ${LINK_SEED_BYTES} bytes`)
  return bytesToBase64Url(Uint8Array.from([kind, ...seed]))
}

/** A short link's kind and seed, or undefined for any other fragment. */
export function decodeLinkFragment(
  fragment: string,
): { kind: LinkKind; seed: Uint8Array } | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(fragment)) return undefined
  const bytes = base64UrlToBytes(fragment)
  if (bytes.length !== LINK_SEED_BYTES + 1) return undefined
  const kind = bytes[0]
  if (kind !== LinkKind.Paylink && kind !== LinkKind.Request && kind !== LinkKind.Donation) {
    return undefined
  }
  return { kind, seed: new Uint8Array(bytes.subarray(1)) }
}
