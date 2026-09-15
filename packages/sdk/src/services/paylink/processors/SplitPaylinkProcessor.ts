import { FieldLike } from "@aztec/aztec.js/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractName, DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { CommitmentInput, ClaimInput } from "../types.js"
import { BasePaylinkProcessor, DepositArg, PaylinkConstructorArgs } from "./BasePaylinkProcessor.js"
import type { SplitPayoutMode } from "@obsidion/core/types"
import type { Point } from "@aztec/foundation/curves/grumpkin"
import { Fr } from "@aztec/aztec.js/fields"

export const MAX_SPLIT_MEMBERS = 10
export const MIN_SPLIT_MEMBERS = 2

// Mirrors split_link_note's PROPOSAL_HASH_SEP; @zkpassport/poseidon2 matches noir stdlib.
const PROPOSAL_HASH_SEP = 4811n

/** Mirrors split_link_note's MODE_* constants. */
export const SPLIT_MODE_CODES: Record<SplitPayoutMode, number> = {
  "multisig": 0,
  "creator-only": 1,
}

export function splitModeFromCode(code: number): SplitPayoutMode {
  const entry = Object.entries(SPLIT_MODE_CODES).find(([, c]) => c === code)
  if (!entry) throw new Error(`unknown split payout mode ${code}`)
  return entry[0] as SplitPayoutMode
}

/** The hash a member's signature commits to: Poseidon2([SEP, ...amounts padded to 10]). */
export function computeSplitProposalHash(amounts: bigint[]): string {
  const padded = [...amounts]
  while (padded.length < MAX_SPLIT_MEMBERS) padded.push(0n)
  if (padded.length > MAX_SPLIT_MEMBERS) throw new Error("too many amounts")
  return `0x${poseidon2Hash([PROPOSAL_HASH_SEP, ...padded])
    .toString(16)
    .padStart(64, "0")}`
}

/** Pads a member roster to the contract's fixed [AztecAddress; 10] shape. */
export function padSplitMembers(members: AztecAddress[]): AztecAddress[] {
  if (members.length < MIN_SPLIT_MEMBERS || members.length > MAX_SPLIT_MEMBERS) {
    throw new Error(`split link needs ${MIN_SPLIT_MEMBERS}-${MAX_SPLIT_MEMBERS} members`)
  }
  const padded = [...members]
  while (padded.length < MAX_SPLIT_MEMBERS) padded.push(AztecAddress.ZERO)
  return padded
}

/**
 * Processor for split paylinks — a shared pot with a fixed member roster. No commitment and no
 * deposit call: the roster and config are the escrow's immutables, so the address commits to them
 * and the first contribution is the pot's first on-chain call.
 */
export class SplitPaylinkProcessor extends BasePaylinkProcessor {
  async computeCommitmentHash(_input?: CommitmentInput): Promise<FieldLike> {
    return 0n
  }

  getContractName(): ContractName {
    return DEFAULT_CONTRACTS.paylinkSplit
  }

  /** A pot has no deposit call: its config is the address, and `fund` is its first call. */
  getConstructorArgs(_args: PaylinkConstructorArgs): DepositArg[] {
    throw new Error("split links are funded, not deposited")
  }

  /** Split links have no claim proof — payouts are authorized by member signatures. */
  async prepareClaimInputs(_proof: ClaimInput): Promise<null> {
    return null
  }
}
