/**
 * Off-chain payout authorization for split and group links: one Grumpkin Schnorr key per ACCOUNT
 * (derived from the master secret, so a restored wallet signs again without any per-pot state),
 * signatures over an escrow-bound message, and the wire/limb encodings the contract and the XMTP
 * rail share. Pots and groups sign different messages under separate domains, so neither flavor's
 * signature carries over to the other.
 *
 * Mirrors `libs/split_link_note`: `compute_pot_approval_message`, `compute_group_approval_message`,
 * and the `[s.lo, s.hi, e.lo, e.hi]` limb layout. @zkpassport/poseidon2 matches noir stdlib's
 * `Poseidon2::hash`.
 */
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Schnorr, SchnorrSignature } from "@aztec/foundation/crypto/schnorr"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { GrumpkinScalar, Point } from "@aztec/foundation/curves/grumpkin"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { Buffer } from "buffer"
import { MAX_SPLIT_MEMBERS, computeSplitProposalHash } from "./processors/SplitPaylinkProcessor.js"
import { computeGroupProposalHash } from "./processors/GroupPaylinkProcessor.js"
import type { GroupPayout, GroupSignature } from "@obsidion/core/types"

// Frozen 4-byte ASCII selector ("POTS"). Changing it changes every account's pot-signing key.
const POT_SIGNING_KEY_SEPARATOR = 0x504f5453
// Mirrors split_link_note's POT_APPROVAL_MSG_SEP / GROUP_APPROVAL_MSG_SEP.
const POT_APPROVAL_MSG_SEP = 4814n
const GROUP_APPROVAL_MSG_SEP = 4816n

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

// ── Groups ───────────────────────────────────────────────────────────────────
// Same account key, a distinct domain, and a proposal hash that covers the legs, the client salt,
// and whether the proposal closes the group.

export { computeGroupProposalHash }

/** The Field a group proposal's approvers sign. */
export function computeGroupApprovalMessage(args: {
  groupAddress: AztecAddress
  chainId: Fr
  version: Fr
  proposalHash: string
}): Fr {
  return new Fr(
    poseidon2Hash([
      GROUP_APPROVAL_MSG_SEP,
      args.groupAddress.toBigInt(),
      args.chainId.toBigInt(),
      args.version.toBigInt(),
      Fr.fromString(args.proposalHash).toBigInt(),
    ]),
  )
}

export async function signGroupProposal(args: {
  masterSecret: Fr
  groupAddress: AztecAddress
  chainId: Fr
  version: Fr
  payout: GroupPayout
}): Promise<{ signature: string; proposalHash: string }> {
  const proposalHash = computeGroupProposalHash(args.payout)
  const msg = computeGroupApprovalMessage({ ...args, proposalHash })
  const signature = await new Schnorr().constructSignature(
    msg,
    derivePotSigningKey(args.masterSecret),
  )
  return { signature: encodePotSignature(signature), proposalHash }
}

/** False for any malformed input; never throws. */
export async function verifyGroupSignature(args: {
  pubkey: Point | string
  groupAddress: AztecAddress
  chainId: Fr
  version: Fr
  payout: GroupPayout
  signature: string
}): Promise<boolean> {
  try {
    const pubkey = typeof args.pubkey === "string" ? decodePotPubkey(args.pubkey) : args.pubkey
    const msg = computeGroupApprovalMessage({
      ...args,
      proposalHash: computeGroupProposalHash(args.payout),
    })
    return await new Schnorr().verifySignature(msg, pubkey, decodePotSignature(args.signature))
  } catch {
    return false
  }
}

/** The contract's `[[Field; 4]; 10]` signature calldata: limbs at each signer's slot, zeros
 * elsewhere. */
export function buildDistributeSignatures(
  memberCount: number,
  signatures: (PotMemberSignature | GroupSignature)[],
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
