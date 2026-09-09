/**
 * Per-interface call shapes for the paylink escrows, keyed by the interface id a link declares.
 * The three generations differ in what `claim` and `refund` take and whether an L1 claim exists:
 *
 *   v1  claim(recipient, nonce); refund_pre_claim / refund_post_claim (direct: no args, sender is
 *       msg_sender; email: sender, nonce); no claim_to_l1; note without refundable_until or memo.
 *   v2  claim(recipient, nonce, meta); refund(sender, nonce, meta); claim_to_l1; note without memo.
 *   v3  claim(recipient, nonce); refund(sender, nonce); claim_to_l1; today's note.
 *
 * Callers select by the interface id a resolution carries and never branch on version.
 */
import type { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import type { ContractBase, ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import type { FieldLike } from "@aztec/aztec.js/abi"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { RawPaylinkNote } from "../paylink/paylinkNoteData.js"
import { unpackPaylinkData } from "../paylink/paylinkNoteData.js"
import { buildTransferMetaForSend } from "../transferMeta.js"

/** The zkJWT inputs an email escrow's `claim` takes, in contract order. */
export interface EmailClaimProof {
  vkey: FieldLike[]
  proof: FieldLike[]
  emailHash: Fr
  preEmailHash: Fr
  audHash: Fr
  iat: Fr
  jwkId: Fr
  hIss: Fr
}

export interface EscrowClaimArgs {
  recipient: AztecAddress
  /** 0 for a self-claim, fresh for a sponsored one. */
  authwitNonce: Fr
  email?: EmailClaimProof
}

export type RefundPhase = "before-claimable" | "after-claimable"

export interface EscrowRefundArgs {
  sender: AztecAddress
  authwitNonce: Fr
  /** Where the refund window stands at submit time; only `refundNeedsPhase` generations read it. */
  phase?: RefundPhase
}

export interface EscrowClaimToL1Args {
  l1Recipient: EthAddress
  processorTip: bigint
  proverTip: bigint
}

export interface PaylinkEscrowAdapter {
  claim(escrow: ContractBase, args: EscrowClaimArgs): ContractFunctionInteraction
  refund(escrow: ContractBase, args: EscrowRefundArgs): ContractFunctionInteraction
  /** Absent when the generation has no L1 claim. */
  claimToL1?(escrow: ContractBase, args: EscrowClaimToL1Args): ContractFunctionInteraction
  /** A refund sent through the FPC (sender != msg_sender) needs an explicit sender argument. */
  sponsoredRefund: boolean
  /** The generation names its refund branch, so the caller supplies `phase`. */
  refundNeedsPhase: boolean
  /** Today's note shape from what this generation's `sync_note` returns. */
  noteView(raw: Record<string, unknown>): RawPaylinkNote
}

const emailArgs = (p: EmailClaimProof) => [
  p.vkey,
  p.proof,
  p.emailHash,
  p.preEmailHash,
  p.audHash,
  p.iat,
  p.jwkId,
  p.hIss,
]

// A retired-lane payout carries no memo or tag: the link formats of those generations do not
// reach today's decoder with one.
const emptyMeta = () => buildTransferMetaForSend({})

/** Notes that predate `refundable_until` were refundable only before the claim window opened. */
function noteWithDefaults(raw: Record<string, unknown>): RawPaylinkNote {
  const note = raw as Record<string, unknown> & { data: Fr }
  const refundable_until =
    note.refundable_until !== undefined
      ? (note.refundable_until as Fr)
      : new Fr(unpackPaylinkData(note.data).from_claimable)
  return {
    ...note,
    refundable_until,
    memo: (note.memo as Fr | undefined) ?? Fr.ZERO,
  } as RawPaylinkNote
}

const v3: PaylinkEscrowAdapter = {
  claim: (escrow, a) =>
    a.email
      ? escrow.methods.claim!(...emailArgs(a.email), a.recipient, a.authwitNonce)
      : escrow.methods.claim!(a.recipient, a.authwitNonce),
  refund: (escrow, a) => escrow.methods.refund!(a.sender, a.authwitNonce),
  claimToL1: (escrow, a) => escrow.methods.claim_to_l1!(a.l1Recipient, a.processorTip, a.proverTip),
  sponsoredRefund: true,
  refundNeedsPhase: false,
  noteView: (raw) => raw as RawPaylinkNote,
}

const v2: PaylinkEscrowAdapter = {
  claim: (escrow, a) =>
    a.email
      ? escrow.methods.claim!(...emailArgs(a.email), a.recipient, a.authwitNonce, emptyMeta())
      : escrow.methods.claim!(a.recipient, a.authwitNonce, emptyMeta()),
  refund: (escrow, a) => escrow.methods.refund!(a.sender, a.authwitNonce, emptyMeta()),
  claimToL1: (escrow, a) => escrow.methods.claim_to_l1!(a.l1Recipient, a.processorTip, a.proverTip),
  sponsoredRefund: true,
  refundNeedsPhase: false,
  noteView: noteWithDefaults,
}

function refundBranch(phase: RefundPhase | undefined): "refund_pre_claim" | "refund_post_claim" {
  if (!phase) throw new Error("this escrow generation needs the refund phase")
  return phase === "before-claimable" ? "refund_pre_claim" : "refund_post_claim"
}

const directV1: PaylinkEscrowAdapter = {
  claim: (escrow, a) => escrow.methods.claim!(a.recipient, a.authwitNonce),
  // The contract refunds msg_sender, so only the creator's own account can call it.
  refund: (escrow, a) => escrow.methods[refundBranch(a.phase)]!(),
  sponsoredRefund: false,
  refundNeedsPhase: true,
  noteView: noteWithDefaults,
}

const emailV1: PaylinkEscrowAdapter = {
  claim: (escrow, a) => {
    if (!a.email) throw new Error("an email escrow claim needs the zkJWT proof")
    return escrow.methods.claim!(...emailArgs(a.email), a.recipient, a.authwitNonce)
  },
  refund: (escrow, a) => escrow.methods[refundBranch(a.phase)]!(a.sender, a.authwitNonce),
  sponsoredRefund: true,
  refundNeedsPhase: true,
  noteView: noteWithDefaults,
}

// The L1 exit is a direct-link operation: the email flavor's `claim_to_l1` carries a zkJWT proof
// the sponsored batch has no budget for, so no adapter drives it.
const emailFlavor = ({ claimToL1: _, ...rest }: PaylinkEscrowAdapter): PaylinkEscrowAdapter => rest

export const PAYLINK_ESCROW_ADAPTERS: Readonly<Record<string, PaylinkEscrowAdapter>> = {
  "paylink-direct-v3": v3,
  "paylink-direct-v2": v2,
  "paylink-direct-v1": directV1,
  "paylink-email-v3": emailFlavor(v3),
  "paylink-email-v2": emailFlavor(v2),
  "paylink-email-v1": emailV1,
}

export function paylinkEscrowAdapter(interfaceId: string): PaylinkEscrowAdapter {
  const adapter = PAYLINK_ESCROW_ADAPTERS[interfaceId]
  if (!adapter) throw new Error(`no paylink escrow adapter for interface ${interfaceId}`)
  return adapter
}

/** The refund branch the first generation must name, from the note's window and chain time. */
export function refundPhase(note: { claimableFrom: number }, nowSec: number): RefundPhase {
  return nowSec < note.claimableFrom ? "before-claimable" : "after-claimable"
}

/** Unix seconds at the L2 tip: the clock the escrow's window is measured against. */
export async function latestChainSeconds(node: Pick<AztecNode, "getBlockData">): Promise<number> {
  const header = (await node.getBlockData("latest"))?.header
  if (!header) throw new Error("no L2 block — is the node running?")
  return Number(header.globalVariables.timestamp)
}
