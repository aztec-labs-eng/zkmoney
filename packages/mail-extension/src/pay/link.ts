import { fieldToHex } from "./fields"

/** Where the claim page is served. Mirrors the wallet's `PAYLINK_DOMAIN` default. */
export const CLAIM_ORIGIN = "https://paylink.zk.money"

const CLAIM_PATH = "/invoice"

/** Names one payment across the reply, the escrow and the claimer's challenge. */
export function newLinkId(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(16)))
}

/**
 * The URL the payer drops into the reply. The payload rides in the fragment, so it stays out of
 * the static host's request logs and out of `Referer` headers on anything the claim page loads.
 *
 * The link is a bearer token scoped to the thread: everyone on that thread can open it, which for
 * a two party invoice thread is the payee. It does not yet carry the escrow reconstruction
 * payload or the commitment salt, both of which a real claim needs. See DESIGN.md.
 */
export function buildClaimLink(commitment: bigint, linkId: string, origin = CLAIM_ORIGIN): string {
  if (!linkId.trim()) throw new Error("linkId is empty")
  const payload = new URLSearchParams({ c: fieldToHex(commitment), l: linkId })
  return `${trimSlash(origin)}${CLAIM_PATH}#${payload.toString()}`
}

/** Reads back what `buildClaimLink` wrote. */
export function parseClaimLink(url: string): { commitment: bigint; linkId: string } {
  const payload = new URLSearchParams(new URL(url).hash.slice(1))
  const commitment = payload.get("c")
  const linkId = payload.get("l")
  if (!commitment || !linkId) throw new Error("claim link is missing its payload")
  return { commitment: BigInt(commitment), linkId }
}

function trimSlash(origin: string): string {
  return origin.endsWith("/") ? origin.slice(0, -1) : origin
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}
