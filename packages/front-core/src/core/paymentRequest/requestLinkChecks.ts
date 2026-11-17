/**
 * The checks a payer's wallet runs on a request link before it pays, copied from the web wallet's
 * pay page (`requestLink.ts`, `RequestLandingScreen.tsx`) and its Ethereum route
 * (`accountlessRequest.ts`, `accountlessRequestErrors.ts`). Pure: whatever they judge comes in as
 * an argument.
 */
import { normalizeTag } from "../../utils/normalizeTag"
import { decodeRequestInline, type RequestInlinePacket } from "./requestInlineCodec"

/**
 * Pure validation for a decoded request-link packet. `networkId` compares against the ROLLUP
 * ADDRESS the encoder stamps — not the `aztec-<network>` label used for XMTP signals. Legacy v1/v2
 * packets carry no tokenAddress: the with-account flow tolerates that (the send uses the wallet's
 * own token), the accountless surface must reject it (token pairing is unverifiable).
 */
export type RequestLinkProblem = "expired" | "wrongNetwork" | "wrongToken" | "legacyUnverifiable"

export function validateRequestPacket(
  packet: RequestInlinePacket,
  env: { rollupAddress: string; l2Token: string; requireTokenAddress: boolean },
  now: number,
): RequestLinkProblem | null {
  if (packet.expiresAt && now > packet.expiresAt) return "expired"
  // A Receive code names no network or token: it is for the payer's own.
  if (packet.compact) return null
  if (packet.networkId !== env.rollupAddress) return "wrongNetwork"
  if (packet.tokenAddress) {
    if (packet.tokenAddress.toLowerCase() !== env.l2Token.toLowerCase()) return "wrongToken"
  } else if (env.requireTokenAddress) {
    return "legacyUnverifiable"
  }
  return null
}

/**
 * Why the tag names another L2 account than the link pins. `moved`: the tag's account recorded the
 * pinned address before, as when a backup passkey moves the account to a new address. `otherOwner`:
 * it never did. `unknown`: its history could not be read.
 */
export type RequesterMismatch = "moved" | "otherOwner" | "unknown"

/**
 * `unknownPayee`: a pay page for a tag nobody holds, such as a mistyped `<tag>.zk.money`.
 * `notUpgraded`: the payee's tag is still on a retired rollup.
 * `requesterMoved` / `requesterChanged` / `requesterMismatch`: the tag names another L2 account
 * than the link pins: the requester's own new one, another owner's, or one whose history could not
 * be read.
 */
export type PayProblem =
  | RequestLinkProblem
  | "unknownPayee"
  | "notUpgraded"
  | "requesterMoved"
  | "requesterChanged"
  | "requesterMismatch"

export const MISMATCH_PROBLEM = {
  moved: "requesterMoved",
  otherOwner: "requesterChanged",
  unknown: "requesterMismatch",
} as const satisfies Record<RequesterMismatch, PayProblem>

/** 31 random bytes: a valid field, so it can ride in the transfer's request reference. */
export function standingRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(31))
  return `0x00${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`
}

/** The request a bare `/pay/<tag>` stands for: any amount, to the tag, on this wallet's network. */
export function standingPacket(tag: string): RequestInlinePacket {
  return { requestId: standingRequestId(), requesterTag: tag, amountAtomic: 0n, networkId: "" }
}

/** What a request link holds: the tag of its pay page, when it is one, and its fragment. */
export interface RequestLinkParts {
  tag?: string
  fragment?: string
}

/**
 * The request a link carries, or null when it carries none. `standing`: the link is a bare pay
 * page, so the packet was built here, not read from the link, and only its payee can be wrong.
 */
export function readRequestLink(
  link: RequestLinkParts,
): { packet: RequestInlinePacket; standing: boolean } | null {
  // The link is untrusted input and its tag derives the payee's deposit address, which a
  // different case resolves differently. Fold it once here so every consumer agrees; a tag
  // that does not survive the fold is a link nothing can be paid to.
  const payee = link.tag === undefined ? undefined : normalizeTag(link.tag)
  if (payee === null) return null
  if (!link.fragment) return payee ? { packet: standingPacket(payee), standing: true } : null
  let decoded: RequestInlinePacket
  try {
    decoded = decodeRequestInline(link.fragment)
  } catch {
    return null
  }
  const requesterTag = normalizeTag(decoded.requesterTag)
  // A pay page names one payee; a fragment for another is not its request.
  if (requesterTag === null || (payee && payee !== requesterTag)) return null
  return { packet: { ...decoded, requesterTag }, standing: false }
}

/** A full link pins the whole L2 address; a code pins its first bytes. */
export function pinsRequester(pin: string, l2Address: string): boolean {
  return l2Address.toLowerCase().startsWith(pin.toLowerCase())
}
