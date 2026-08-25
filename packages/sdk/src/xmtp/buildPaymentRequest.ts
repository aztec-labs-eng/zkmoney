/**
 * Builders for the `AztecPaymentRequestContent` payloads — one per lifecycle
 * kind (announce / fulfilled / declined).
 *
 * Pure functions — no side effects, no I/O — so they can be unit-tested in Node
 * without a running XMTP client. The validated content is handed to the XMTP
 * codec (`AztecPaymentRequestCodec.encode`) by the caller, which performs a
 * second Zod validation on encode.
 */

import {
  AztecPaymentRequestContentSchema,
  type AztecPaymentRequestContent,
  type PotKindWire,
  type PotPayoutModeWire,
} from "./types.js"

export interface BuildPaymentRequestArgs {
  /** Join key minted by the requester; echoed back on fulfill/decline. */
  requestId: string
  /** Requester's Aztec tag (normalized, e.g. `"alice"`) — the payee. */
  requesterTag: string
  /**
   * Amount in the token's smallest units as a string (or bigint, coerced to
   * string). `0` means "any amount". Stringified to avoid JSON precision loss.
   */
  amountAtomic: string | bigint
  /** The token's on-chain address (hex) and UI metadata. */
  token: {
    address: string
    symbol?: string
    decimals: number
  }
  /** Aztec network the request targets. */
  networkId: string
  /** Optional short note, ≤500 chars per the content-type schema. */
  note?: string
  /** Optional paylink URL this request points at (e.g. a shared-pot link). */
  link?: string
  /** Marks the request as a shared-pot invitation rather than a bill. */
  invite?: "split-pot"
  /** Pot invites: the payout policy the invitee is agreeing to. */
  potMode?: PotPayoutModeWire
  /** Pot invites: pot or group. Omitted means pot. */
  potKind?: PotKindWire
  /** Pot invites: the pot's display name (<= 48 UTF-8 bytes). */
  potName?: string
  /** Optional soft expiry (epoch ms). */
  expiresAt?: number
}

/** Build the `request` announcement payload and validate it against the schema. */
export function buildPaymentRequest(args: BuildPaymentRequestArgs): AztecPaymentRequestContent {
  const amountStr =
    typeof args.amountAtomic === "bigint" ? args.amountAtomic.toString() : args.amountAtomic

  const draft: Record<string, unknown> = {
    kind: "request",
    requestId: args.requestId,
    requesterTag: args.requesterTag,
    amountAtomic: amountStr,
    token: normalizeHex(args.token.address),
    decimals: args.token.decimals,
    networkId: args.networkId,
  }
  // Only include optional fields when meaningful — an absent note should be
  // absent, not an empty string.
  if (args.token.symbol) draft.tokenSymbol = args.token.symbol
  if (args.note) draft.note = args.note
  if (args.link) draft.link = args.link
  if (args.invite) draft.invite = args.invite
  if (args.potMode) draft.potMode = args.potMode
  if (args.potKind) draft.potKind = args.potKind
  if (args.potName) draft.potName = args.potName
  if (args.expiresAt !== undefined) draft.expiresAt = args.expiresAt

  return AztecPaymentRequestContentSchema.parse(draft)
}

export interface BuildPaymentRequestFulfilledArgs {
  requestId: string
  fulfillmentTxHash: string
  networkId: string
}

/** Build the `request-fulfilled` signal payload. */
export function buildPaymentRequestFulfilled(
  args: BuildPaymentRequestFulfilledArgs,
): AztecPaymentRequestContent {
  return AztecPaymentRequestContentSchema.parse({
    kind: "request-fulfilled",
    requestId: args.requestId,
    fulfillmentTxHash: normalizeHex(args.fulfillmentTxHash),
    networkId: args.networkId,
  })
}

export interface BuildPaymentRequestDeclinedArgs {
  requestId: string
  networkId: string
}

/** Build the `request-declined` signal payload. */
export function buildPaymentRequestDeclined(
  args: BuildPaymentRequestDeclinedArgs,
): AztecPaymentRequestContent {
  return AztecPaymentRequestContentSchema.parse({
    kind: "request-declined",
    requestId: args.requestId,
    networkId: args.networkId,
  })
}

export interface BuildPaymentRequestAcceptedArgs {
  requestId: string
  networkId: string
  /** The joiner's pot-signing pubkey (`encodePotPubkey` form). */
  signingPubkey?: string
  /** Invite-link joins: the joiner's own tag. */
  joinerTag?: string
  /** Which flavor is being joined. Omitted means pot. */
  potKind?: PotKindWire
}

/** Build the `request-accepted` signal payload (pot-invite join; no tx involved). */
export function buildPaymentRequestAccepted(
  args: BuildPaymentRequestAcceptedArgs,
): AztecPaymentRequestContent {
  const draft: Record<string, unknown> = {
    kind: "request-accepted",
    requestId: args.requestId,
    networkId: args.networkId,
  }
  if (args.signingPubkey) draft.signingPubkey = args.signingPubkey.toLowerCase()
  if (args.joinerTag) draft.joinerTag = args.joinerTag
  if (args.potKind) draft.potKind = args.potKind
  return AztecPaymentRequestContentSchema.parse(draft)
}

export interface BuildPotSignatureArgs {
  potAddress: string
  networkId: string
  proposalHash: string
  amountsAtomic: (string | bigint)[]
  memberIndex: number
  senderTag: string
  signature: string
  /** Which flavor the signature authorizes. Omitted means pot. */
  potKind?: PotKindWire
  /** The pot's display name (<= 48 UTF-8 bytes). */
  potName?: string
  /** Group proposals: the client salt the proposal hash covers. */
  salt?: string
  /** Group proposals: true when the proposal also closes the group. */
  closesGroup?: boolean
}

/** Build the `pot-signature` payload. `requestId` derives from the escrow, proposal, and slot, so a
 * re-broadcast of the same signature carries the same id. `amountsAtomic` is roster-ordered for both
 * flavors; a group proposal adds the salt and the close flag, which is everything else the receiver
 * needs to recompute the hash. */
export function buildPotSignature(args: BuildPotSignatureArgs): AztecPaymentRequestContent {
  const potAddress = normalizeHex(args.potAddress)
  const proposalHash = normalizeHex(args.proposalHash)
  const draft: Record<string, unknown> = {
    kind: "pot-signature",
    requestId: potSignatureRequestId(potAddress, proposalHash, args.memberIndex),
    potAddress,
    networkId: args.networkId,
    proposalHash,
    amountsAtomic: args.amountsAtomic.map((a) => a.toString()),
    memberIndex: args.memberIndex,
    senderTag: args.senderTag,
    signature: normalizeHex(args.signature),
  }
  if (args.potKind) draft.potKind = args.potKind
  if (args.potName) draft.potName = args.potName
  if (args.salt) draft.salt = normalizeHex(args.salt)
  if (args.closesGroup !== undefined) draft.closesGroup = args.closesGroup
  return AztecPaymentRequestContentSchema.parse(draft)
}

export function potSignatureRequestId(
  potAddress: string,
  proposalHash: string,
  memberIndex: number,
): string {
  return `pot-sig-${potAddress.slice(2, 18)}-${proposalHash.slice(2, 18)}-${memberIndex}`
}

function normalizeHex(input: string): string {
  const lower = input.toLowerCase()
  return lower.startsWith("0x") ? lower : `0x${lower}`
}
