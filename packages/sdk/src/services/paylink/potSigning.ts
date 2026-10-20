/**
 * Off-chain authorization for split links and the group IOU ledger: one Grumpkin Schnorr key per
 * ACCOUNT (derived from the master secret, so a restored wallet signs again without any per-pot
 * state), signatures over a domain-bound message, and the wire/limb encodings the contract and the
 * XMTP rail share. Pot payouts and ledger entries sign under separate domains, so no signature
 * carries from one to the other.
 *
 * Mirrors `libs/split_link_note`: the proposal hash, `compute_pot_approval_message`, the pot
 * nullifiers and the `[s.lo, s.hi, e.lo, e.hi]` limb layout. @zkpassport/poseidon2 matches noir
 * stdlib's `Poseidon2::hash`.
 */
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Schnorr, SchnorrSignature } from "@aztec/foundation/crypto/schnorr"
import { sha256ToField } from "@aztec/foundation/crypto/sha256"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { GrumpkinScalar, Point } from "@aztec/foundation/curves/grumpkin"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { Buffer } from "buffer"
import {
  MAX_SPLIT_MEMBERS,
  MIN_SPLIT_MEMBERS,
  SPLIT_MODE_CODES,
  padSplitMembers,
} from "./processors/SplitPaylinkProcessor.js"
import type { SplitPayoutMode } from "@obsidion/core/types"
import {
  POT_ACTIONS,
  type GroupSplitKindWire,
  type PotAction,
  type PotOutBuildWire,
  type PotProposalWire,
} from "../../xmtp/types.js"
import { TX_AMOUNT_CAP } from "@oxide/oxide-lib/oxide_constants.gen.js"
import type { PotArrival } from "./potArrivals.js"

// Frozen 4-byte ASCII selector ("POTS"). Changing it changes every account's pot-signing key.
const POT_SIGNING_KEY_SEPARATOR = 0x504f5453
// Mirrors split_link_note's POT_APPROVAL_MSG_SEP.
const POT_APPROVAL_MSG_SEP = 4814n

const POINT_HEX = /^0x[0-9a-f]{128}$/
const SIGNATURE_HEX = /^0x[0-9a-f]{128}$/

/** A member's signature over one proposal, addressed by roster slot. */
export interface PotMemberSignature {
  memberIndex: number
  /** `encodePotSignature` form: 0x + s || e (64 bytes). */
  signature: string
}

export function derivePotSigningKey(masterSecret: Fr): GrumpkinScalar {
  return sha512ToGrumpkinScalar([masterSecret, POT_SIGNING_KEY_SEPARATOR])
}

export async function derivePotSigningPubkey(masterSecret: Fr): Promise<Point> {
  return new Schnorr().computePublicKey(derivePotSigningKey(masterSecret))
}

/** 0x + x || y, lowercase (the `signingPubkey` wire form). */
export function encodePotPubkey(pubkey: Point): string {
  return `0x${pubkey.toBuffer().toString("hex")}`
}

export function decodePotPubkey(hex: string): Point {
  if (!POINT_HEX.test(hex)) throw new Error("malformed pot signing pubkey")
  return Point.fromBuffer(Buffer.from(hex.slice(2), "hex"))
}

/** 0x + s || e, lowercase (the `pot-signature` wire form). */
export function encodePotSignature(signature: SchnorrSignature): string {
  return `0x${signature.toBuffer().toString("hex")}`
}

export function decodePotSignature(hex: string): SchnorrSignature {
  if (!SIGNATURE_HEX.test(hex)) throw new Error("malformed pot signature")
  return new SchnorrSignature(Buffer.from(hex.slice(2), "hex"))
}

/** The Field a pot-signing key signs: bound to the pot address and the chain (same key material
 * yields the same escrow address on every network). */
export function computePotApprovalMessage(args: {
  potAddress: AztecAddress
  chainId: Fr
  version: Fr
  proposalHash: string
}): Fr {
  return new Fr(
    poseidon2Hash([
      POT_APPROVAL_MSG_SEP,
      args.potAddress.toBigInt(),
      args.chainId.toBigInt(),
      args.version.toBigInt(),
      Fr.fromString(args.proposalHash).toBigInt(),
    ]),
  )
}

const POT_MEMBER_SEP = 0x706f74n

/**
 * The stealth secret behind `member`'s deposit addresses for the pot with escrow secret `secret`.
 * Derived from the roster, which rides the link, so every link holder derives every member's
 * addresses and can tell whose address a deposit reached.
 */
export function potMemberStealthSecret(secret: Fr, member: AztecAddress): Fr {
  return new Fr(poseidon2Hash([POT_MEMBER_SEP, secret.toBigInt(), member.toBigInt()]))
}

// ── Pot proposals ────────────────────────────────────────────────────────────
// Every approved pot action is one proposal: its action, a salt, a deadline, an optional proposal it
// supersedes, up to two legs, per-slot shares or debits, an out leg, and the slot sum its signers saw.
// Fields an action does not use are zero, so one 35-field layout hashes every action.

export const POT_LEGS = 2
export const POT_MEMO_MAX_BYTES = 48
/** Arrivals one proposal may credit. */
export const POT_MAX_CREDITS = 40
/** How long a new proposal stays runnable. */
export const POT_PROPOSAL_TTL_SECONDS = 7n * 86_400n
/** Mirrors split_link_note's SHARE_CAP: the largest burn of a pot that saves. */
export const POT_SHARE_CAP = (TX_AMOUNT_CAP * 4n) / 5n

// Mirror split_link_note's separators.
const POT_PROPOSAL_SEP = 4819n
const POT_PROPOSAL_NULLIFIER_SEP = 4820n
const POT_TERMINAL_NULLIFIER_SEP = 4821n
const POT_JOIN_SEP = 4822n
const PAYOUT_TICKET_SEP = 4825n
const POT_SETTLES_DOMAIN = "obsidion/pot-settles-round:1"

/** Mirrors split_link_note's ACTION_* codes. 4, 5 and 8 are retired. */
export const POT_ACTION_CODES: Record<PotAction, number> = {
  pay: 1,
  close: 2,
  refund: 3,
  sweep: 6,
  cancel: 7,
}

export type { PotAction }

export interface PotLeg {
  to: AztecAddress
  amount: bigint
}

/** The one burn a pot that saves makes in a pay or close. `build` is what signers rebuild the
 * destination from; it is not hashed. */
export interface PotOutLeg {
  l1Executor: EthAddress
  userPayloadHash: Fr
  amount: bigint
  meta: Fr[]
  build?: PotOutBuildWire
}

export interface PotProposal {
  action: PotAction
  salt: Fr
  /** Unix seconds; the tx must land before it. */
  validUntil: bigint
  memo?: string
  supersedes?: Fr
  legs: PotLeg[]
  /** Roster length. CLOSE/SWEEP: each slot's payout. REFUND: the extra on top of each slot. */
  shares: bigint[]
  /** Roster length. PAY only. */
  debits: bigint[]
  out?: PotOutLeg
  /** CLOSE, REFUND and SWEEP: the sum of every slot the signers saw. The run reverts on any other. */
  slotsTotal: bigint
  /**
   * CLOSE, REFUND and SWEEP: the pot's approved actions run so far (`approvedActions` in its status).
   * The run reverts once another has run. Absent means 0.
   */
  approvedActions?: number
  /** CLOSE only: the group tab round this payout settles. */
  settles?: { groupId: string; round: string }
  /**
   * A pot that saves: arrivals the run credits first. A close, refund or sweep counts them in
   * `slotsTotal`; a pay may credit them to cover its debits. Not hashed: a wrong set reverts.
   */
  credits?: PotArrival[]
}

/** A proposal with a fresh salt, a 7-day deadline and zero slots. */
export function newPotProposal(
  action: PotAction,
  memberCount: number,
  partial: Partial<Omit<PotProposal, "action">> = {},
): PotProposal {
  const zeros = () => Array.from({ length: memberCount }, () => 0n)
  return {
    action,
    salt: Fr.random(),
    validUntil: BigInt(Math.floor(Date.now() / 1000)) + POT_PROPOSAL_TTL_SECONDS,
    legs: [],
    shares: zeros(),
    debits: zeros(),
    slotsTotal: 0n,
    ...partial,
  }
}

/** Why a proposal cannot run for a roster of `memberCount`, or null. */
export function potProposalProblem(p: PotProposal, memberCount: number): string | null {
  if (!POT_ACTIONS.includes(p.action)) return "unknown action"
  if (memberCount < MIN_SPLIT_MEMBERS || memberCount > MAX_SPLIT_MEMBERS) return "bad roster size"
  if (p.shares.length !== memberCount || p.debits.length !== memberCount) {
    return "one share and one debit per member"
  }
  if ([...p.shares, ...p.debits].some((v) => v < 0n)) return "negative amount"
  if (p.legs.length > POT_LEGS) return `at most ${POT_LEGS} legs`
  if (p.legs.some((leg) => leg.amount <= 0n || leg.to.isZero())) return "malformed leg"
  if (p.validUntil <= 0n || p.validUntil >= 1n << 64n) return "deadline required"
  if (p.memo !== undefined && Buffer.byteLength(p.memo, "utf8") > POT_MEMO_MAX_BYTES) {
    return "memo too long"
  }
  if (p.memo !== undefined && p.settles !== undefined) return "one of memo or settles"
  if (p.settles && p.action !== "close") return "only a close settles a group tab"
  if (p.credits?.length) {
    if (p.action === "cancel") return "a cancel credits nothing"
    if (p.credits.length > POT_MAX_CREDITS) return `at most ${POT_MAX_CREDITS} credits`
    if (p.credits.some((a) => a.amount <= 0n || a.memberIndex < 0 || a.memberIndex >= memberCount))
      return "malformed credit"
    if (new Set(p.credits.map((a) => a.leafIndex)).size !== p.credits.length)
      return "a credit listed twice"
  }
  if (p.slotsTotal < 0n || p.slotsTotal >= 1n << 128n) return "bad slot sum"
  const binds = p.action === "close" || p.action === "refund" || p.action === "sweep"
  if (!binds && p.slotsTotal !== 0n) return "only a close, refund or sweep binds the slots"
  const actions = p.approvedActions ?? 0
  if (!Number.isInteger(actions) || actions < 0 || actions >= 2 ** 32) return "bad action count"
  if (!binds && actions !== 0) return "only a close, refund or sweep binds the action count"
  if (p.out) {
    if (p.out.amount <= 0n) return "out amount required"
    if (p.out.amount > POT_SHARE_CAP) return "out over the share cap"
    if (p.out.l1Executor.isZero()) return "executor required"
    if (p.legs.length > 0) return "a pot that saves pays no legs"
    if (p.action !== "pay" && p.action !== "close") return "only a payment or a close burns"
  }
  const anyShare = p.shares.some((v) => v > 0n)
  const anyDebit = p.debits.some((v) => v > 0n)
  const legs = p.legs.length
  switch (p.action) {
    case "pay":
      if (legs === 0 && !p.out) return "a payment needs a recipient"
      if (anyShare) return "a payment carries no shares"
      if (p.out && p.debits.reduce((a, b) => a + b, 0n) !== p.out.amount) {
        return "debits must equal the out amount"
      }
      return null
    case "close":
    case "sweep":
      if (anyDebit) return "only a payment debits slots"
      if (legs === 0 && !anyShare && !p.out) return "nothing to pay out"
      return null
    case "refund":
      if (anyDebit) return "only a payment debits slots"
      if (legs > 0) return "a refund pays members only"
      return null
    case "cancel":
      if (!p.supersedes || p.supersedes.isZero()) return "nothing to cancel"
      if (p.memo !== undefined || legs > 0 || anyShare || anyDebit)
        return "a cancel carries nothing"
      return null
  }
}

/** The proposal's `memo_hash`: the memo or a settle binding. CANCEL hashes 0. */
export function computePotMemoHash(p: Pick<PotProposal, "action" | "memo" | "settles">): Fr {
  if (p.action === "cancel") return Fr.ZERO
  if (p.settles) return canonicalHash(POT_SETTLES_DOMAIN, [p.settles.groupId, p.settles.round])
  if (p.memo) return sha256ToField([asCalleeBuffer(new TextEncoder().encode(p.memo))])
  return Fr.ZERO
}

/** The proposal as the contract's fixed-width calldata. */
export function padPotProposal(p: PotProposal): {
  recipients: AztecAddress[]
  legAmounts: bigint[]
  shares: bigint[]
  debits: bigint[]
  memoHash: Fr
  supersedes: Fr
} {
  if (p.legs.length > POT_LEGS) throw new Error(`at most ${POT_LEGS} legs`)
  if (p.shares.length > MAX_SPLIT_MEMBERS || p.debits.length > MAX_SPLIT_MEMBERS) {
    throw new Error("too many slots")
  }
  const pad = <T>(values: T[], width: number, zero: T) => [
    ...values,
    ...Array.from({ length: width - values.length }, () => zero),
  ]
  return {
    recipients: pad(
      p.legs.map((leg) => leg.to),
      POT_LEGS,
      AztecAddress.ZERO,
    ),
    legAmounts: pad(
      p.legs.map((leg) => leg.amount),
      POT_LEGS,
      0n,
    ),
    shares: pad(p.shares, MAX_SPLIT_MEMBERS, 0n),
    debits: pad(p.debits, MAX_SPLIT_MEMBERS, 0n),
    memoHash: computePotMemoHash(p),
    supersedes: p.supersedes ?? Fr.ZERO,
  }
}

/** Poseidon2 over the withdraw meta, as `out_fields` hashes it. */
export function computePotMetaHash(meta: Fr[]): Fr {
  return new Fr(poseidon2Hash(meta.map((f) => f.toBigInt())))
}

/** Mirrors `out_fields`: all zero without an out leg. */
export function computePotOutFields(out: PotOutLeg | undefined): Fr[] {
  if (!out || out.amount === 0n) return [Fr.ZERO, Fr.ZERO, Fr.ZERO, Fr.ZERO]
  return [
    out.l1Executor.toField(),
    out.userPayloadHash,
    new Fr(out.amount),
    computePotMetaHash(out.meta),
  ]
}

/** Mirrors `compute_pot_proposal_hash` field for field, over the padded calldata. `0x` + 64 hex. */
export function computePotProposalHashFields(f: {
  action: number
  salt: Fr
  validUntil: bigint
  memoHash: Fr
  supersedes: Fr
  recipients: AztecAddress[]
  legAmounts: bigint[]
  shares: bigint[]
  debits: bigint[]
  out: Fr[]
  slotsTotal: bigint
  approvedActions: number
}): string {
  if (
    f.recipients.length !== POT_LEGS ||
    f.legAmounts.length !== POT_LEGS ||
    f.shares.length !== MAX_SPLIT_MEMBERS ||
    f.debits.length !== MAX_SPLIT_MEMBERS ||
    f.out.length !== 4
  ) {
    throw new Error("proposal fields are not padded")
  }
  return fieldHex(
    poseidon2Hash([
      POT_PROPOSAL_SEP,
      BigInt(f.action),
      f.salt.toBigInt(),
      f.validUntil,
      f.memoHash.toBigInt(),
      f.supersedes.toBigInt(),
      ...f.recipients.map((r) => r.toBigInt()),
      ...f.legAmounts,
      ...f.shares,
      ...f.debits,
      ...f.out.map((v) => v.toBigInt()),
      f.slotsTotal + (BigInt(f.approvedActions) << 128n),
    ]),
  )
}

/** The proposal's hash: what every approval signs. `0x` + 64 hex. */
export function computePotProposalHash(p: PotProposal): string {
  const padded = padPotProposal(p)
  return computePotProposalHashFields({
    ...padded,
    action: POT_ACTION_CODES[p.action],
    salt: p.salt,
    validUntil: p.validUntil,
    out: computePotOutFields(p.out),
    slotsTotal: p.slotsTotal,
    approvedActions: p.approvedActions ?? 0,
  })
}

export async function signPotProposal(args: {
  masterSecret: Fr
  potAddress: AztecAddress
  chainId: Fr
  version: Fr
  proposal: PotProposal
}): Promise<{ signature: string; proposalHash: string }> {
  const proposalHash = computePotProposalHash(args.proposal)
  const msg = computePotApprovalMessage({ ...args, proposalHash })
  const signature = await new Schnorr().constructSignature(
    msg,
    derivePotSigningKey(args.masterSecret),
  )
  return { signature: encodePotSignature(signature), proposalHash }
}

/** False for any malformed input; never throws. */
export async function verifyPotSignature(args: {
  pubkey: Point | string
  potAddress: AztecAddress
  chainId: Fr
  version: Fr
  proposal: PotProposal
  signature: string
}): Promise<boolean> {
  return verifyOver(args.pubkey, args.signature, () =>
    computePotApprovalMessage({ ...args, proposalHash: computePotProposalHash(args.proposal) }),
  )
}

/** Marks a proposal run; `nhkApp` is the escrow's app nullifier hiding key. Not siloed. */
export function potProposalNullifier(proposalHash: Fr | string, nhkApp: Fr): Fr {
  const hash = typeof proposalHash === "string" ? Fr.fromString(proposalHash) : proposalHash
  return new Fr(poseidon2Hash([POT_PROPOSAL_NULLIFIER_SEP, hash.toBigInt(), nhkApp.toBigInt()]))
}

/** Marks the pot closed or refunded. Not siloed. */
export function potTerminalNullifier(kind: "close" | "refund", nhkApp: Fr): Fr {
  return new Fr(
    poseidon2Hash([POT_TERMINAL_NULLIFIER_SEP, BigInt(POT_ACTION_CODES[kind]), nhkApp.toBigInt()]),
  )
}

/** Wire form: plain strings and numbers. */
export function potProposalToWire(p: PotProposal): PotProposalWire {
  const wire: PotProposalWire = {
    action: p.action,
    salt: p.salt.toString(),
    validUntil: Number(p.validUntil),
    legs: p.legs.map((leg) => ({ to: leg.to.toString(), amountAtomic: leg.amount.toString() })),
    shares: p.shares.map(String),
    debits: p.debits.map(String),
  }
  if (p.memo !== undefined) wire.memo = p.memo
  if (p.supersedes) wire.supersedes = p.supersedes.toString()
  if (p.out) {
    wire.out = {
      l1Executor: p.out.l1Executor.toString().toLowerCase(),
      userPayloadHash: p.out.userPayloadHash.toString(),
      amountAtomic: p.out.amount.toString(),
      meta: p.out.meta.map((f) => f.toString()),
      ...(p.out.build && { build: p.out.build }),
    }
  }
  if (p.slotsTotal !== 0n) wire.slotsTotal = p.slotsTotal.toString()
  if (p.approvedActions) wire.approvedActions = p.approvedActions
  if (p.settles) wire.settles = { ...p.settles }
  if (p.credits?.length) {
    wire.credits = p.credits.map((a) => ({
      memberIndex: a.memberIndex,
      leafIndex: a.leafIndex.toString(),
      amountAtomic: a.amount.toString(),
    }))
  }
  return wire
}

/** Throws on a malformed wire proposal. */
export function potProposalFromWire(w: PotProposalWire): PotProposal {
  const p: PotProposal = {
    action: w.action,
    salt: Fr.fromString(w.salt),
    validUntil: BigInt(w.validUntil),
    legs: w.legs.map((leg) => ({
      to: AztecAddress.fromStringUnsafe(leg.to),
      amount: BigInt(leg.amountAtomic),
    })),
    shares: w.shares.map(BigInt),
    debits: w.debits.map(BigInt),
    slotsTotal: BigInt(w.slotsTotal ?? "0"),
  }
  if (w.memo !== undefined) p.memo = w.memo
  if (w.supersedes) p.supersedes = Fr.fromString(w.supersedes)
  if (w.out) {
    p.out = {
      l1Executor: EthAddress.fromString(w.out.l1Executor),
      userPayloadHash: Fr.fromString(w.out.userPayloadHash),
      amount: BigInt(w.out.amountAtomic),
      meta: w.out.meta.map((f) => Fr.fromString(f)),
      ...(w.out.build && { build: w.out.build }),
    }
  }
  if (w.approvedActions) p.approvedActions = w.approvedActions
  if (w.settles) p.settles = { ...w.settles }
  if (w.credits?.length) {
    p.credits = w.credits.map((a) => ({
      memberIndex: a.memberIndex,
      leafIndex: BigInt(a.leafIndex),
      amount: BigInt(a.amountAtomic),
    }))
  }
  return p
}

// ── Payout tickets ───────────────────────────────────────────────────────────
// In a pot that saves, each member signs where their own slot's money goes: an L1 executor and a user
// payload, at least `minOut` per burn, until `validUntil`. Anyone holding the link may then push the
// slot there with `push_out`, and nowhere else.

export interface PayoutTicketInput {
  potAddress: AztecAddress
  chainId: Fr
  version: Fr
  slot: number
  l1Executor: EthAddress
  userPayloadHash: Fr
  minOut: bigint
  /** Unix seconds. */
  validUntil: bigint
}

/** Mirrors `payout_ticket_message`. */
export function computePayoutTicketMessage(t: PayoutTicketInput): Fr {
  return new Fr(
    poseidon2Hash([
      PAYOUT_TICKET_SEP,
      t.potAddress.toBigInt(),
      t.chainId.toBigInt(),
      t.version.toBigInt(),
      BigInt(t.slot),
      t.l1Executor.toField().toBigInt(),
      t.userPayloadHash.toBigInt(),
      t.minOut,
      t.validUntil,
    ]),
  )
}

export async function signPayoutTicket(
  args: PayoutTicketInput & { masterSecret: Fr },
): Promise<string> {
  const signature = await new Schnorr().constructSignature(
    computePayoutTicketMessage(args),
    derivePotSigningKey(args.masterSecret),
  )
  return encodePotSignature(signature)
}

/** False for any malformed input; never throws. */
export async function verifyPayoutTicket(
  args: PayoutTicketInput & { pubkey: Point | string; signature: string },
): Promise<boolean> {
  return verifyOver(args.pubkey, args.signature, () => computePayoutTicketMessage(args))
}

// ── Pot join attestation ─────────────────────────────────────────────────────
// Each member signs, with its pot key, that it holds this pot at this address and names its own L1
// account. A creator that sent members different fragments yields different addresses, so the
// attestations never complete.

export interface PotJoinInput {
  potAddress: AztecAddress
  chainId: Fr
  version: Fr
  memberIndex: number
  member: AztecAddress
  l1Account: EthAddress
}

export function computePotJoinMessage(input: PotJoinInput): Fr {
  return new Fr(
    poseidon2Hash([
      POT_JOIN_SEP,
      input.potAddress.toBigInt(),
      input.chainId.toBigInt(),
      input.version.toBigInt(),
      BigInt(input.memberIndex),
      input.member.toBigInt(),
      input.l1Account.toField().toBigInt(),
    ]),
  )
}

export async function signPotJoin(args: PotJoinInput & { masterSecret: Fr }): Promise<string> {
  const signature = await new Schnorr().constructSignature(
    computePotJoinMessage(args),
    derivePotSigningKey(args.masterSecret),
  )
  return encodePotSignature(signature)
}

/** False for any malformed input; never throws. */
export async function verifyPotJoin(
  args: PotJoinInput & { pubkey: Point | string; signature: string },
): Promise<boolean> {
  return verifyOver(args.pubkey, args.signature, () => computePotJoinMessage(args))
}

// ── Published pot key ────────────────────────────────────────────────────────
// The pot key signs the bootstrap address it is published under, so nobody can publish a key they
// do not hold.

const POT_KEY_DOMAIN = "obsidion/pot-key:1"

export interface PotKeyBindingInput {
  chainId: number | bigint | string
  /** The bootstrap EOA the record is published under. */
  bootstrap: string
}

export function computePotKeyBindingMessage(input: PotKeyBindingInput): Fr {
  return canonicalHash(POT_KEY_DOMAIN, [String(input.chainId), input.bootstrap.toLowerCase()])
}

export async function signPotKeyBinding(
  args: PotKeyBindingInput & { masterSecret: Fr },
): Promise<string> {
  const signature = await new Schnorr().constructSignature(
    computePotKeyBindingMessage(args),
    derivePotSigningKey(args.masterSecret),
  )
  return encodePotSignature(signature)
}

/** False for any malformed input or a key off the curve; never throws. */
export async function verifyPotKeyBinding(
  args: PotKeyBindingInput & { pubkey: Point | string; signature: string },
): Promise<boolean> {
  let point: Point
  try {
    point = typeof args.pubkey === "string" ? decodePotPubkey(args.pubkey) : args.pubkey
  } catch {
    return false
  }
  if (point.isInfinite || !point.isOnCurve()) return false
  return verifyOver(point, args.signature, () => computePotKeyBindingMessage(args))
}

// ── Group ledger (IOUs) ──────────────────────────────────────────────────────
// A group's expenses are claims about the real world, not on-chain state, so they are signed but
// never proved. The recorder signs a canonical byte encoding of the entry; the groupId is inside it,
// so an entry lifted out of one group verifies against nothing in another.
//
// Byte layout, shared with front-core: every element is `u32be(utf8ByteLength) || utf8Bytes`,
// concatenated in the fixed order below, then sha256 reduced into a field. Length prefixes make the
// encoding injective, so no value can be shifted into its neighbour, and the order is fixed in code
// rather than read off object keys, so field ordering cannot change the hash.
//
//   group-expense      domain, groupId, id, payerTag, description, amount, splitKind,
//                      count(between), between..., count(weights), weights...,
//                      recordedAt, recordedBy
//   group-expense-void domain, groupId, id, recordedBy
//   group-settled      domain, groupId, fromTag, toTag, amount, txHash
//   group-settlement   domain, groupId, round, count(edges),
//                      (fromTag, toTag, amount) per edge, proposedBy, proposedAt
//
// Amounts and counts are canonical base-10; txHash is lowercased. Domains are frozen: changing one
// invalidates every signature minted under it.

const GROUP_EXPENSE_DOMAIN = "obsidion/group-expense:1"
const GROUP_EXPENSE_VOID_DOMAIN = "obsidion/group-expense-void:1"
const GROUP_SETTLEMENT_DOMAIN = "obsidion/group-settled:1"
const GROUP_SETTLEMENT_ROUND_DOMAIN = "obsidion/group-settlement-round:1"

/** One recorded real-world cost. Mirrors front-core's `GroupExpense` minus its signature, so a
 * stored record signs and verifies as-is. `id` is `expenseId` on the wire. */
export interface GroupExpenseSigningInput {
  groupId: string
  id: string
  payerTag: string
  description: string
  /** Base units. */
  amount: bigint | string
  between: string[]
  splitKind: GroupSplitKindWire
  weights?: (bigint | string)[]
  recordedAt: number
  recordedBy: string
}

/** A retraction of one entry by its original recorder. */
export interface GroupExpenseVoidSigningInput {
  groupId: string
  id: string
  recordedBy: string
}

/** A whole settle-up plan, signed as one message. Edge order is part of the hash: the plan is
 * derived deterministically, so a reordered list is a different plan. */
export interface GroupSettlementRoundSigningInput {
  groupId: string
  /** Identifies the ledger state being settled. */
  round: string
  edges: { fromTag: string; toTag: string; amount: bigint | string }[]
  proposedBy: string
  proposedAt: number
}

/** One settle-up transfer announced back to the group. */
export interface GroupSettlementSigningInput {
  groupId: string
  fromTag: string
  toTag: string
  /** Base units. */
  amount: bigint | string
  txHash: string
}

/** The signed field for one expense. `0x` + 64 hex. */
export function canonicalGroupExpenseHash(expense: GroupExpenseSigningInput): string {
  return groupExpenseMessage(expense).toString()
}

export function canonicalGroupExpenseVoidHash(input: GroupExpenseVoidSigningInput): string {
  return groupExpenseVoidMessage(input).toString()
}

export function canonicalGroupSettlementHash(input: GroupSettlementSigningInput): string {
  return groupSettlementMessage(input).toString()
}

export function canonicalGroupSettlementRoundHash(input: GroupSettlementRoundSigningInput): string {
  return groupSettlementRoundMessage(input).toString()
}

export async function signGroupExpense(args: {
  masterSecret: Fr
  expense: GroupExpenseSigningInput
}): Promise<{ signature: string; expenseHash: string }> {
  const msg = groupExpenseMessage(args.expense)
  const signature = await new Schnorr().constructSignature(
    msg,
    derivePotSigningKey(args.masterSecret),
  )
  return { signature: encodePotSignature(signature), expenseHash: msg.toString() }
}

/** False for any malformed input; never throws. */
export async function verifyGroupExpense(args: {
  pubkey: Point | string
  expense: GroupExpenseSigningInput
  signature: string
}): Promise<boolean> {
  return verifyOver(args.pubkey, args.signature, () => groupExpenseMessage(args.expense))
}

export async function signGroupExpenseVoid(args: {
  masterSecret: Fr
  void: GroupExpenseVoidSigningInput
}): Promise<{ signature: string; voidHash: string }> {
  const msg = groupExpenseVoidMessage(args.void)
  const signature = await new Schnorr().constructSignature(
    msg,
    derivePotSigningKey(args.masterSecret),
  )
  return { signature: encodePotSignature(signature), voidHash: msg.toString() }
}

/** False for any malformed input; never throws. */
export async function verifyGroupExpenseVoid(args: {
  pubkey: Point | string
  void: GroupExpenseVoidSigningInput
  signature: string
}): Promise<boolean> {
  return verifyOver(args.pubkey, args.signature, () => groupExpenseVoidMessage(args.void))
}

export async function signGroupSettlement(args: {
  masterSecret: Fr
  settlement: GroupSettlementSigningInput
}): Promise<{ signature: string; settlementHash: string }> {
  const msg = groupSettlementMessage(args.settlement)
  const signature = await new Schnorr().constructSignature(
    msg,
    derivePotSigningKey(args.masterSecret),
  )
  return { signature: encodePotSignature(signature), settlementHash: msg.toString() }
}

/** False for any malformed input; never throws. */
export async function verifyGroupSettlement(args: {
  pubkey: Point | string
  settlement: GroupSettlementSigningInput
  signature: string
}): Promise<boolean> {
  return verifyOver(args.pubkey, args.signature, () => groupSettlementMessage(args.settlement))
}

export async function signGroupSettlementRound(args: {
  masterSecret: Fr
  round: GroupSettlementRoundSigningInput
}): Promise<{ signature: string; roundHash: string }> {
  const msg = groupSettlementRoundMessage(args.round)
  const signature = await new Schnorr().constructSignature(
    msg,
    derivePotSigningKey(args.masterSecret),
  )
  return { signature: encodePotSignature(signature), roundHash: msg.toString() }
}

/** False for any malformed input; never throws. */
export async function verifyGroupSettlementRound(args: {
  pubkey: Point | string
  round: GroupSettlementRoundSigningInput
  signature: string
}): Promise<boolean> {
  return verifyOver(args.pubkey, args.signature, () => groupSettlementRoundMessage(args.round))
}

function groupExpenseMessage(expense: GroupExpenseSigningInput): Fr {
  const weights = expense.weights ?? []
  return canonicalHash(GROUP_EXPENSE_DOMAIN, [
    expense.groupId,
    expense.id,
    expense.payerTag,
    expense.description,
    decimal(expense.amount),
    expense.splitKind,
    decimal(expense.between.length),
    ...expense.between,
    decimal(weights.length),
    ...weights.map(decimal),
    decimal(expense.recordedAt),
    expense.recordedBy,
  ])
}

function groupExpenseVoidMessage(input: GroupExpenseVoidSigningInput): Fr {
  return canonicalHash(GROUP_EXPENSE_VOID_DOMAIN, [input.groupId, input.id, input.recordedBy])
}

function groupSettlementMessage(input: GroupSettlementSigningInput): Fr {
  return canonicalHash(GROUP_SETTLEMENT_DOMAIN, [
    input.groupId,
    input.fromTag,
    input.toTag,
    decimal(input.amount),
    input.txHash.toLowerCase(),
  ])
}

function groupSettlementRoundMessage(input: GroupSettlementRoundSigningInput): Fr {
  return canonicalHash(GROUP_SETTLEMENT_ROUND_DOMAIN, [
    input.groupId,
    input.round,
    decimal(input.edges.length),
    ...input.edges.flatMap((edge) => [edge.fromTag, edge.toTag, decimal(edge.amount)]),
    input.proposedBy,
    decimal(input.proposedAt),
  ])
}

/** The shared group layout above. Also used by the group chat kinds in `xmtp/groupChatSigning`. */
export function canonicalHash(domain: string, parts: string[]): Fr {
  const encoder = new TextEncoder()
  const chunks = [domain, ...parts].map((part) => encoder.encode(part))
  const message = new Uint8Array(chunks.reduce((total, chunk) => total + 4 + chunk.length, 0))
  const lengths = new DataView(message.buffer)
  let at = 0
  for (const chunk of chunks) {
    lengths.setUint32(at, chunk.length, false)
    message.set(chunk, at + 4)
    at += 4 + chunk.length
  }
  return sha256ToField([asCalleeBuffer(message)])
}

/**
 * The message as whichever `Buffer` class the callee tests with `Buffer.isBuffer`. The polyfill and
 * the platform's global are not always the same class, and a foreign instance — or a plain
 * `Uint8Array` — fails that check and throws. Assembling the bytes plainly and converting at this
 * one boundary is what keeps the two identities from diverging.
 */
function asCalleeBuffer(bytes: Uint8Array): Buffer {
  const Callee = (globalThis as { Buffer?: typeof Buffer }).Buffer ?? Buffer
  return Callee.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/** Canonical base-10, so `"0600"`, `600`, and `600n` all encode identically. Throws on a
 * non-integer. */
function decimal(value: bigint | string | number): string {
  return BigInt(value).toString()
}

/** False for any malformed input; never throws. */
export async function verifyOver(
  pubkey: Point | string,
  signature: string,
  message: () => Fr,
): Promise<boolean> {
  try {
    const point = typeof pubkey === "string" ? decodePotPubkey(pubkey) : pubkey
    return await new Schnorr().verifySignature(message(), point, decodePotSignature(signature))
  } catch {
    return false
  }
}

/** The contract's `[[Field; 4]; 10]` signature calldata: limbs at each signer's slot, zeros
 * elsewhere. */
export function buildPotSignatures(memberCount: number, signatures: PotMemberSignature[]): Fr[][] {
  const rows: Fr[][] = Array.from({ length: MAX_SPLIT_MEMBERS }, () => [
    Fr.ZERO,
    Fr.ZERO,
    Fr.ZERO,
    Fr.ZERO,
  ])
  for (const { memberIndex, signature } of signatures) {
    if (!Number.isInteger(memberIndex) || memberIndex < 0 || memberIndex >= memberCount) {
      throw new Error(`signature slot ${memberIndex} is outside the roster`)
    }
    rows[memberIndex] = [...decodePotSignature(signature).toLimbFields()]
  }
  return rows
}

/** Pads the roster's signer pubkeys to the contract's fixed width as (x[], y[]) coordinate arrays. */
export function padSplitSignerPubkeys(pubkeys: Point[]): { x: Fr[]; y: Fr[] } {
  if (pubkeys.length > MAX_SPLIT_MEMBERS) throw new Error("too many signer pubkeys")
  const x = pubkeys.map((p) => p.x)
  const y = pubkeys.map((p) => p.y)
  while (x.length < MAX_SPLIT_MEMBERS) {
    x.push(Fr.ZERO)
    y.push(Fr.ZERO)
  }
  return { x, y }
}

// Mirror split_link_note's separators; @zkpassport/poseidon2 matches noir stdlib.
const MEMBERS_HASH_SEP = 4810n
const POT_IMMUTABLES_SEP = 4826n

function fieldHex(v: bigint): string {
  return `0x${v.toString(16).padStart(64, "0")}`
}

/** The pot's config as one field, mirroring `pack_config_data`: mode, threshold, member count, and
 * the refund date (0 = none). */
export function packSplitConfigData(config: {
  mode: SplitPayoutMode
  threshold: number
  memberCount: number
  expiresAt: bigint
}): Fr {
  return new Fr(
    (BigInt(SPLIT_MODE_CODES[config.mode]) << 80n) +
      (BigInt(config.threshold) << 72n) +
      (BigInt(config.memberCount) << 64n) +
      config.expiresAt,
  )
}

/** Mirrors `compute_members_hash`: the roster and signing pubkeys, padded to the fixed width. */
export function computeSplitMembersHash(members: AztecAddress[], signerPubkeys: Point[]): Fr {
  const padded = padSplitMembers(members)
  const { x, y } = padSplitSignerPubkeys(signerPubkeys)
  return Fr.fromString(
    fieldHex(
      poseidon2Hash([
        MEMBERS_HASH_SEP,
        ...padded.map((m) => m.toBigInt()),
        ...x.map((f) => f.toBigInt()),
        ...y.map((f) => f.toBigInt()),
      ]),
    ),
  )
}

/**
 * Mirrors `compute_pot_immutables_hash`: what the escrow address commits to. A link holder
 * derives the address from this and the link's keys; every call proves its calldata against it.
 * A pot that saves names the sUSDS portal its arrivals come from; a DAI pot passes zero.
 */
export function computeSplitImmutablesHash(
  members: AztecAddress[],
  signerPubkeys: Point[],
  configData: Fr,
  tokenAddress: AztecAddress,
  arrivalPortal: EthAddress,
): Fr {
  return Fr.fromString(
    fieldHex(
      poseidon2Hash([
        POT_IMMUTABLES_SEP,
        computeSplitMembersHash(members, signerPubkeys).toBigInt(),
        configData.toBigInt(),
        tokenAddress.toBigInt(),
        arrivalPortal.toField().toBigInt(),
      ]),
    ),
  )
}
