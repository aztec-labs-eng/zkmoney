/**
 * Off-chain authorization for split links and the group IOU ledger: one Grumpkin Schnorr key per
 * ACCOUNT (derived from the master secret, so a restored wallet signs again without any per-pot
 * state), signatures over a domain-bound message, and the wire/limb encodings the contract and the
 * XMTP rail share. Pot payouts and ledger entries sign under separate domains, so no signature
 * carries from one to the other.
 *
 * Mirrors `libs/split_link_note`: `compute_pot_approval_message` and the
 * `[s.lo, s.hi, e.lo, e.hi]` limb layout. @zkpassport/poseidon2 matches noir stdlib's
 * `Poseidon2::hash`.
 */
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Schnorr, SchnorrSignature } from "@aztec/foundation/crypto/schnorr"
import { sha256ToField } from "@aztec/foundation/crypto/sha256"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { GrumpkinScalar, Point } from "@aztec/foundation/curves/grumpkin"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { Buffer } from "buffer"
import {
  MAX_SPLIT_MEMBERS,
  SPLIT_MODE_CODES,
  computeSplitProposalHash,
  padSplitMembers,
} from "./processors/SplitPaylinkProcessor.js"
import type { SplitPayoutMode } from "@obsidion/core/types"
import type { GroupSplitKindWire } from "../../xmtp/types.js"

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

export async function signPotProposal(args: {
  masterSecret: Fr
  potAddress: AztecAddress
  chainId: Fr
  version: Fr
  amounts: bigint[]
}): Promise<{ signature: string; proposalHash: string }> {
  const proposalHash = computeSplitProposalHash(args.amounts)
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
  amounts: bigint[]
  signature: string
}): Promise<boolean> {
  try {
    const pubkey = typeof args.pubkey === "string" ? decodePotPubkey(args.pubkey) : args.pubkey
    const msg = computePotApprovalMessage({
      ...args,
      proposalHash: computeSplitProposalHash(args.amounts),
    })
    return await new Schnorr().verifySignature(msg, pubkey, decodePotSignature(args.signature))
  } catch {
    return false
  }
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

function canonicalHash(domain: string, parts: string[]): Fr {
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

async function verifyOver(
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
export function buildDistributeSignatures(
  memberCount: number,
  signatures: PotMemberSignature[],
): Fr[][] {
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
const POT_IMMUTABLES_SEP = 4818n

const fieldHex = (v: bigint): string => `0x${v.toString(16).padStart(64, "0")}`

/** The pot's config as one field, mirroring `pack_config_data`: mode, threshold, member count, expiry. */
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
 */
export function computeSplitImmutablesHash(
  members: AztecAddress[],
  signerPubkeys: Point[],
  configData: Fr,
  tokenAddress: AztecAddress,
): Fr {
  return Fr.fromString(
    fieldHex(
      poseidon2Hash([
        POT_IMMUTABLES_SEP,
        computeSplitMembersHash(members, signerPubkeys).toBigInt(),
        configData.toBigInt(),
        tokenAddress.toBigInt(),
      ]),
    ),
  )
}
