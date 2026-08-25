import { FieldLike } from "@aztec/aztec.js/abi"
import { Fr } from "@aztec/aztec.js/fields"
import type { Point } from "@aztec/foundation/curves/grumpkin"
import { ContractName, DEFAULT_CONTRACTS } from "@obsidion/contracts"
import type { GroupPayout } from "@obsidion/core/types"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { CommitmentInput, ClaimInput } from "../types.js"
import { BasePaylinkProcessor, PaylinkConstructorArgs } from "./BasePaylinkProcessor.js"
import { MAX_SPLIT_MEMBERS, SPLIT_MODE_CODES, padSplitMembers } from "./SplitPaylinkProcessor.js"

// Mirrors split_link_note's GROUP_PROPOSAL_HASH_SEP; @zkpassport/poseidon2 matches noir stdlib.
const GROUP_PROPOSAL_HASH_SEP = 4815n

/** Mirrors split_link_note's MAX_PAYOUT_LEGS: the private call stack caps the token fan-out. */
export const MAX_GROUP_PAYOUT_LEGS = 6

const SALT_HEX = /^0x[0-9a-f]{64}$/
/** Salts stay below 2^253 so every mint parses as a Field on both sides. */
const MAX_GROUP_SALT = 1n << 253n

/** The proposal salt as a Field. Rejects anything a `Fr.fromString` would throw on. */
export function parseGroupSalt(salt: string): Fr {
  if (!SALT_HEX.test(salt)) throw new Error("malformed group proposal salt")
  const value = BigInt(salt)
  if (value >= MAX_GROUP_SALT) throw new Error("group proposal salt out of range")
  return new Fr(value)
}

/**
 * The contract's fixed-width `(recipients, amounts)` leg calldata in canonical form: legs packed at
 * the front, recipient slots strictly increasing, amounts positive. Canonical ordering is what
 * makes the sparse payout and the roster-ordered amount vector the XMTP rail gossips two views of
 * one proposal, so both hash alike.
 *
 * A zero-leg proposal encodes to all zeros. That is only legal on a close (an emptied group must
 * still be able to stop accepting contributions); the leg-count rule lives with the callers that
 * know whether this is a close.
 */
export function padGroupPayoutLegs(payout: GroupPayout): {
  recipients: number[]
  amounts: bigint[]
} {
  const { recipients, amounts } = payout
  if (recipients.length !== amounts.length) throw new Error("one amount per recipient required")
  if (recipients.length > MAX_GROUP_PAYOUT_LEGS) {
    throw new Error(`a group payout carries at most ${MAX_GROUP_PAYOUT_LEGS} legs`)
  }
  const legs = recipients.map((recipient, i) => {
    if (!Number.isInteger(recipient) || recipient < 0 || recipient >= MAX_SPLIT_MEMBERS) {
      throw new Error(`recipient slot ${recipient} is outside the roster`)
    }
    const amount = amounts[i]!
    if (amount <= 0n) throw new Error("group payout legs must be positive")
    return { recipient, amount }
  })
  legs.sort((a, b) => a.recipient - b.recipient)
  for (let i = 1; i < legs.length; i++) {
    if (legs[i]!.recipient === legs[i - 1]!.recipient) {
      throw new Error(`recipient slot ${legs[i]!.recipient} appears twice`)
    }
  }
  const paddedRecipients = legs.map((l) => l.recipient)
  const paddedAmounts = legs.map((l) => l.amount)
  while (paddedRecipients.length < MAX_SPLIT_MEMBERS) {
    paddedRecipients.push(0)
    paddedAmounts.push(0n)
  }
  return { recipients: paddedRecipients, amounts: paddedAmounts }
}

/** A payout must move money; only a close may carry no legs. */
export function assertGroupPayoutLegs(payout: GroupPayout): void {
  if (!payout.close && payout.recipients.length === 0) {
    throw new Error("group payout needs at least one leg")
  }
}

/**
 * The proposal as the `pot-signature` wire carries it: one amount per roster slot, zero where a
 * member is paid nothing. A zero-amount recipient is therefore not representable, which is why the
 * contract rejects a zero-amount leg.
 */
export function groupPayoutToRosterAmounts(payout: GroupPayout, memberCount: number): bigint[] {
  const rosterAmounts = new Array<bigint>(memberCount).fill(0n)
  const { recipients, amounts } = padGroupPayoutLegs(payout)
  for (const [i, recipient] of recipients.entries()) {
    const amount = amounts[i]!
    if (amount === 0n) continue
    if (recipient >= memberCount)
      throw new Error(`recipient slot ${recipient} is outside the roster`)
    rosterAmounts[recipient] = amount
  }
  return rosterAmounts
}

/** The inverse: rebuild the canonical sparse payout from the roster-ordered wire form. */
export function groupPayoutFromRosterAmounts(
  rosterAmounts: bigint[],
  salt: string,
  close = false,
): GroupPayout {
  const recipients: number[] = []
  const amounts: bigint[] = []
  for (const [i, amount] of rosterAmounts.entries()) {
    if (amount === 0n) continue
    recipients.push(i)
    amounts.push(amount)
  }
  return { recipients, amounts, salt, close }
}

/**
 * The hash a member's signature commits to. Covers the canonical legs, the salt that makes a repeat
 * payout a distinct proposal, and whether the proposal also closes the group — so a payout approval
 * can never be executed as a close.
 */
export function computeGroupProposalHash(payout: GroupPayout): string {
  const { recipients, amounts } = padGroupPayoutLegs(payout)
  return `0x${poseidon2Hash([
    GROUP_PROPOSAL_HASH_SEP,
    ...recipients.map((r) => BigInt(r)),
    ...amounts,
    parseGroupSalt(payout.salt).toBigInt(),
    payout.close ? 1n : 0n,
  ])
    .toString(16)
    .padStart(64, "0")}`
}

/**
 * Processor for group paylinks — a long-running shared balance with a fixed member roster.
 * No commitment: membership is enforced against the config note's members hash.
 */
export class GroupPaylinkProcessor extends BasePaylinkProcessor {
  async computeCommitmentHash(_input?: CommitmentInput): Promise<FieldLike> {
    return 0n
  }

  getContractName(): ContractName {
    return DEFAULT_CONTRACTS.paylinkGroup
  }

  /**
   * Matches PaylinkGroup.setup(members, signer_pk_x, signer_pk_y, member_count, mode, threshold,
   * token_address). A group has no expiry and no seed contribution.
   */
  getConstructorArgs(args: PaylinkConstructorArgs): FieldLike[] {
    if (!args.members?.length) throw new Error("group link setup requires members")
    if (!args.threshold) throw new Error("group link setup requires a threshold")
    const memberCount = args.members.length
    if (args.threshold > memberCount) throw new Error("threshold exceeds member count")
    if (args.signerPubkeys?.length !== memberCount) {
      throw new Error("group link setup requires one signer pubkey per member")
    }
    const x = args.signerPubkeys.map((p: Point) => p.x)
    const y = args.signerPubkeys.map((p: Point) => p.y)
    while (x.length < MAX_SPLIT_MEMBERS) {
      x.push(Fr.ZERO)
      y.push(Fr.ZERO)
    }
    return [
      padSplitMembers(args.members),
      x,
      y,
      memberCount,
      SPLIT_MODE_CODES[args.mode ?? "multisig"],
      args.threshold,
      args.token,
    ] as unknown as FieldLike[]
  }

  /** Group links have no claim proof — payouts are authorized by member signatures. */
  async prepareClaimInputs(_proof: ClaimInput): Promise<null> {
    return null
  }
}
