/**
 * Builders for the `AztecPaymentRequestContent` payloads — one per kind, covering the
 * request lifecycle, pot signatures, and the group ledger. Fulfillment has no payload: it rides
 * the on-chain `Transfer.meta`.
 *
 * Pure functions — no side effects, no I/O — so they can be unit-tested in Node
 * without a running XMTP client. The validated content is handed to the XMTP
 * codec (`AztecPaymentRequestCodec.encode`) by the caller, which performs a
 * second Zod validation on encode.
 */

import {
  AztecPaymentRequestContentSchema,
  type AztecPaymentRequestContent,
  type GroupSplitKindWire,
  type PayoutTicketWire,
  type PotKindWire,
  type PotPayoutModeWire,
  type PotProposalWire,
  type SkyEscrowArgsWire,
} from "./types.js"

export interface BuildPaymentRequestArgs {
  /** Join key minted by the requester (`0x`-hex field); echoed back on decline, rides `Transfer.meta` on fulfillment. */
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
  /** The joiner's own L2 account address (`AztecAddress.toString()`), so the creator seats them
   * under the address they actually control. */
  joinerL2Address?: string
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
  if (args.joinerL2Address) draft.joinerL2Address = normalizeHex(args.joinerL2Address)
  if (args.potKind) draft.potKind = args.potKind
  return AztecPaymentRequestContentSchema.parse(draft)
}

export interface BuildPotSignatureArgs {
  potAddress: string
  networkId: string
  proposalHash: string
  /** `potProposalToWire` form. */
  proposal: PotProposalWire
  /** Proposals approved together in one click share it. */
  bundleId?: string
  memberIndex: number
  senderTag: string
  signature: string
  /** Which flavor the signature authorizes. Omitted means pot. */
  potKind?: PotKindWire
  /** The pot's display name (<= 48 UTF-8 bytes). */
  potName?: string
}

/** Build the `pot-signature` payload. `requestId` derives from the escrow, proposal, and slot, so a
 * re-broadcast of the same signature carries the same id. */
export function buildPotSignature(args: BuildPotSignatureArgs): AztecPaymentRequestContent {
  const potAddress = normalizeHex(args.potAddress)
  const proposalHash = normalizeHex(args.proposalHash)
  const draft: Record<string, unknown> = {
    kind: "pot-signature",
    requestId: potSignatureRequestId(potAddress, proposalHash, args.memberIndex),
    potAddress,
    networkId: args.networkId,
    proposalHash,
    proposal: args.proposal,
    memberIndex: args.memberIndex,
    senderTag: args.senderTag,
    signature: normalizeHex(args.signature),
  }
  if (args.bundleId) draft.bundleId = args.bundleId
  if (args.potKind) draft.potKind = args.potKind
  if (args.potName) draft.potName = args.potName
  return AztecPaymentRequestContentSchema.parse(draft)
}

export interface BuildPotJoinArgs {
  potAddress: string
  networkId: string
  memberIndex: number
  member: string
  l1Account: string
  senderTag: string
  signature: string
  /** A pot that saves: the joiner's first payout ticket. */
  payoutTicket?: PayoutTicketWire
}

/** Build the `pot-join` attestation. One per (pot, slot), so a re-broadcast dedupes. */
export function buildPotJoin(args: BuildPotJoinArgs): AztecPaymentRequestContent {
  const potAddress = normalizeHex(args.potAddress)
  return AztecPaymentRequestContentSchema.parse({
    kind: "pot-join",
    requestId: `pot-join-${potAddress.slice(2, 18)}-${args.memberIndex}`,
    potAddress,
    networkId: args.networkId,
    memberIndex: args.memberIndex,
    member: normalizeHex(args.member),
    l1Account: normalizeHex(args.l1Account),
    senderTag: args.senderTag,
    signature: normalizeHex(args.signature),
    ...(args.payoutTicket && { payoutTicket: args.payoutTicket }),
  })
}

/** Build a `pot-payout-ticket`. One id per (pot, slot, expiry), so a re-broadcast dedupes. */
export function buildPotPayoutTicket(args: {
  potAddress: string
  networkId: string
  memberIndex: number
  senderTag: string
  ticket: PayoutTicketWire
}): AztecPaymentRequestContent {
  const potAddress = normalizeHex(args.potAddress)
  return AztecPaymentRequestContentSchema.parse({
    kind: "pot-payout-ticket",
    requestId: `pot-ticket-${potAddress.slice(2, 18)}-${args.memberIndex}-${
      args.ticket.validUntil
    }`,
    potAddress,
    networkId: args.networkId,
    memberIndex: args.memberIndex,
    senderTag: args.senderTag,
    ticket: args.ticket,
  })
}

/** Build a `pot-paid`: what someone outside a pot needs to claim what it paid them. */
export function buildPotPaid(args: {
  networkId: string
  portal: string
  escrow: string
  nonce: string
  salt: string
  recoverySalt: string
  amountAtomic: string | bigint
  senderTag: string
}): AztecPaymentRequestContent {
  const escrow = normalizeHex(args.escrow)
  const nonce = normalizeHex(args.nonce)
  return AztecPaymentRequestContentSchema.parse({
    kind: "pot-paid",
    requestId: `pot-paid-${escrow.slice(2, 18)}-${nonce.slice(2, 18)}`,
    networkId: args.networkId,
    portal: normalizeHex(args.portal),
    escrow,
    nonce,
    salt: normalizeHex(args.salt),
    recoverySalt: normalizeHex(args.recoverySalt),
    amountAtomic: args.amountAtomic.toString(),
    senderTag: args.senderTag,
  })
}

/** Build a `pot-address`: a member's L1 deposit address for a pot that saves. */
export function buildPotAddress(args: {
  potAddress: string
  networkId: string
  memberIndex: number
  factory: string
  escrowArgs: SkyEscrowArgsWire
  senderTag: string
}): AztecPaymentRequestContent {
  const potAddress = normalizeHex(args.potAddress)
  return AztecPaymentRequestContentSchema.parse({
    kind: "pot-address",
    requestId: `pot-address-${potAddress.slice(2, 18)}-${args.escrowArgs.nonce.slice(2, 18)}`,
    potAddress,
    networkId: args.networkId,
    memberIndex: args.memberIndex,
    factory: normalizeHex(args.factory),
    escrowArgs: args.escrowArgs,
    senderTag: args.senderTag,
  })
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

// ── Group ledger ─────────────────────────────────────────────────────────────
// A group is a shared record of real-world costs, not an escrow. These three payloads are the whole
// ledger rail: record a cost, retract one, and announce a settling transfer. Only the last involves
// money, and it moves through the ordinary transfer path.

export interface BuildGroupExpenseArgs {
  groupId: string
  /** Id minted by the recorder; voids address it. */
  expenseId: string
  /** Who paid in the real world. */
  payerTag: string
  /** What it was for (<= 64 UTF-8 bytes). */
  description: string
  /** The cost in the token's base units. Must be positive. */
  amountAtomic: string | bigint
  /** Roster tags sharing the cost. Non-empty, deduped, at most 10. */
  between: string[]
  splitKind: GroupSplitKindWire
  /** `shares`: one weight per `between` entry. `exact`: one base-unit amount per entry, summing to
   * `amountAtomic`. Omit for `equal`. */
  weights?: (string | bigint)[]
  /** Epoch ms the recorder stamped. */
  recordedAt: number
  /** Whose signing key produced `signature`. */
  recordedBy: string
  /** The claimed sender. Defaults to `recordedBy`, which is who signed. */
  senderTag?: string
  /** `signGroupExpense` output. */
  signature: string
}

/** Build the `group-expense` payload. Validation is the schema's: a non-positive amount, an empty
 * or duplicated `between`, a weight list that does not match it, or `exact` weights that miss the
 * total all throw here rather than reaching the wire. */
export function buildGroupExpense(args: BuildGroupExpenseArgs): AztecPaymentRequestContent {
  const draft: Record<string, unknown> = {
    kind: "group-expense",
    requestId: groupExpenseRequestId(args.groupId, args.expenseId),
    groupId: args.groupId,
    expenseId: args.expenseId,
    payerTag: args.payerTag,
    description: args.description,
    amountAtomic: decimal(args.amountAtomic),
    between: args.between,
    splitKind: args.splitKind,
    recordedAt: args.recordedAt,
    recordedBy: args.recordedBy,
    senderTag: args.senderTag ?? args.recordedBy,
    signature: normalizeHex(args.signature),
  }
  if (args.weights) draft.weights = args.weights.map(decimal)
  return AztecPaymentRequestContentSchema.parse(draft)
}

export interface BuildGroupExpenseVoidArgs {
  groupId: string
  /** The entry being retracted. */
  expenseId: string
  /** Must be the original recorder for a receiver to apply the void. */
  recordedBy: string
  /** Epoch ms of the retraction. Outside the signature. */
  voidedAt?: number
  /** The claimed sender. Defaults to `recordedBy`. */
  senderTag?: string
  /** `signGroupExpenseVoid` output. */
  signature: string
}

/** Build the `group-expense-void` payload. */
export function buildGroupExpenseVoid(args: BuildGroupExpenseVoidArgs): AztecPaymentRequestContent {
  const draft: Record<string, unknown> = {
    kind: "group-expense-void",
    requestId: groupExpenseVoidRequestId(args.groupId, args.expenseId),
    groupId: args.groupId,
    expenseId: args.expenseId,
    recordedBy: args.recordedBy,
    senderTag: args.senderTag ?? args.recordedBy,
    signature: normalizeHex(args.signature),
  }
  if (args.voidedAt !== undefined) draft.voidedAt = args.voidedAt
  return AztecPaymentRequestContentSchema.parse(draft)
}

export interface BuildGroupSettlementArgs {
  groupId: string
  /** Identifies the ledger state this plan settles. */
  round: string
  /** The whole netted plan. Order is signed over. */
  edges: { fromTag: string; toTag: string; amountAtomic: string | bigint }[]
  /** Who proposed the round. */
  proposedBy: string
  proposedAt: number
  /** The claimed sender. Defaults to `proposedBy`. */
  senderTag?: string
  /** `signGroupSettlementRound` output. */
  signature: string
}

/** Build the `group-settlement` payload: one message carrying a whole settle-up round, never one
 * per edge. Receivers recompute the plan from their own ledger and refuse a round that disagrees,
 * so nobody has to trust the proposer. */
export function buildGroupSettlement(args: BuildGroupSettlementArgs): AztecPaymentRequestContent {
  return AztecPaymentRequestContentSchema.parse({
    kind: "group-settlement",
    requestId: groupSettlementRequestId(args.groupId, args.round),
    groupId: args.groupId,
    round: args.round,
    edges: args.edges.map((edge) => ({
      fromTag: edge.fromTag,
      toTag: edge.toTag,
      amountAtomic: decimal(edge.amountAtomic),
    })),
    proposedBy: args.proposedBy,
    proposedAt: args.proposedAt,
    senderTag: args.senderTag ?? args.proposedBy,
    signature: normalizeHex(args.signature),
  })
}

export interface BuildGroupSettledArgs {
  groupId: string
  /** Payer of the settling transfer. */
  fromTag: string
  /** Payee of the settling transfer. */
  toTag: string
  amountAtomic: string | bigint
  /** The L2 transfer that cleared the debt. */
  txHash: string
  /** The round this edge belongs to. Omit for a transfer settled outside a plan. */
  round?: string
  /** Epoch ms the payer stamped. Outside the signature. */
  settledAt?: number
  /** Which chain `txHash` lives on. Omit for the group's own network. */
  networkId?: string
  /** The claimed sender. Defaults to `fromTag`, who paid and signed. */
  senderTag?: string
  /** `signGroupSettlement` output. */
  signature: string
}

/** Build the `group-settled` payload. */
export function buildGroupSettled(args: BuildGroupSettledArgs): AztecPaymentRequestContent {
  const txHash = normalizeHex(args.txHash)
  const draft: Record<string, unknown> = {
    kind: "group-settled",
    requestId: groupSettledRequestId(args.groupId, txHash),
    groupId: args.groupId,
    fromTag: args.fromTag,
    toTag: args.toTag,
    amountAtomic: decimal(args.amountAtomic),
    txHash,
    senderTag: args.senderTag ?? args.fromTag,
    signature: normalizeHex(args.signature),
  }
  if (args.round) draft.round = args.round
  if (args.settledAt !== undefined) draft.settledAt = args.settledAt
  if (args.networkId) draft.networkId = args.networkId
  return AztecPaymentRequestContentSchema.parse(draft)
}

/** Deterministic ids: a re-broadcast of the same entry, void, or settlement dedupes on arrival. */
export function groupExpenseRequestId(groupId: string, expenseId: string): string {
  return `grp-exp-${clampId(groupId)}-${clampId(expenseId)}`
}

export function groupExpenseVoidRequestId(groupId: string, expenseId: string): string {
  return `grp-void-${clampId(groupId)}-${clampId(expenseId)}`
}

export function groupSettlementRequestId(groupId: string, round: string): string {
  return `grp-round-${clampId(groupId)}-${clampId(round)}`
}

export function groupSettledRequestId(groupId: string, txHash: string): string {
  return `grp-set-${clampId(groupId)}-${txHash.slice(2, 18)}`
}

/** Keeps a minted `requestId` inside `PAYMENT_REQUEST_ID_MAX_LEN` whatever the ids feeding it. */
function clampId(id: string): string {
  return id.slice(0, 48)
}

/** Canonical base-10, so `"0600"` and `600n` land on the same wire value. Throws on non-integers. */
function decimal(value: string | bigint): string {
  return BigInt(value).toString()
}
