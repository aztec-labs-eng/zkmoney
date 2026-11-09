/**
 * The pot's rules (`pot/lib` in `@obsidion/contracts`): the hashes its links and proposals
 * commit to, the argument layouts its calls take, and its refund. Domain types are camelCase; each
 * `pot*Args` maps one to the snake_case shape the binding takes.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { DOM_SEP__POT_LINK, DOM_SEP__POT_PROPOSAL } from "@obsidion/core/constants"

/** One member per invite. */
export const POT_MAX_MEMBERS = 8

/** The pot's terms. */
export interface PotConfig {
  token: AztecAddress
  /** The token's `max_note_amount` (see `pot/lib`). */
  transferCap: bigint
  minContribution: bigint
  threshold: number
  /** One per invite. */
  maxMembers: number
  /** Unix seconds from which the pot only refunds. */
  expiresAt: bigint
}

/** A config as `open` takes it. */
export interface PotConfigArgs {
  token: AztecAddress
  transfer_cap: bigint
  min_contribution: bigint
  threshold: number
  max_members: number
  expires_at: bigint
}

/** A payment out of the pot as a whole. */
export interface PotProposal {
  salt: Fr
  validUntil: bigint
  recipient: AztecAddress
  amount: bigint
}

/** A proposal as `propose` and `execute` take it. */
export interface PotProposalArgs {
  salt: Fr
  valid_until: bigint
  recipient: AztecAddress
  amount: bigint
}

function padded<T>(items: T[], length: number, pad: T, what: string): T[] {
  if (items.length > length) throw new Error(`a pot takes at most ${length} ${what}`)
  return [...items, ...Array<T>(length - items.length).fill(pad)]
}

/** The invitees, each a `potLinkInvitee`, as `open` takes them, zero-padded. */
export function potInvitesArgs(invitees: Fr[]): Fr[] {
  return padded(invitees, POT_MAX_MEMBERS, Fr.ZERO, "invites")
}

/** An invite's invitee. Only the holder of its link knows `inviteSecret`. */
export function potLinkInvitee(inviteSecret: Fr): Promise<Fr> {
  return poseidon2HashWithSeparator([inviteSecret], DOM_SEP__POT_LINK)
}

export function potConfigArgs(config: PotConfig): PotConfigArgs {
  return {
    token: config.token,
    transfer_cap: config.transferCap,
    min_contribution: config.minContribution,
    threshold: config.threshold,
    max_members: config.maxMembers,
    expires_at: config.expiresAt,
  }
}

export function potProposalArgs(proposal: PotProposal): PotProposalArgs {
  return {
    salt: proposal.salt,
    valid_until: proposal.validUntil,
    recipient: proposal.recipient,
    amount: proposal.amount,
  }
}

/** Hashes the proposal's Noir serialization. */
export function potProposalHash(args: PotProposalArgs): Promise<Fr> {
  return poseidon2HashWithSeparator(
    [args.salt, new Fr(args.valid_until), args.recipient.toField(), new Fr(args.amount)],
    DOM_SEP__POT_PROPOSAL,
  )
}

/** The approvers as `execute` takes them: increasing, zero-padded. */
export function potApprovers(accounts: AztecAddress[]): AztecAddress[] {
  const sorted = [...accounts].sort((a, b) => compareFields(a.toField(), b.toField()))
  return padded(sorted, POT_MAX_MEMBERS, AztecAddress.ZERO, "approvers")
}

/** What `shares` of `totalShares` take of `balance`: the floor of their part, as `refund` pays it. */
export function potRefund(shares: bigint, totalShares: bigint, balance: bigint): bigint {
  if (shares < 0n || balance < 0n || shares > totalShares || totalShares === 0n) {
    throw new Error("a refund takes shares of a nonzero total and a balance")
  }
  return (shares * balance) / totalShares
}

const TAG_RE = /^[a-z0-9_-]+$/

/** `join`'s `tag`: the tag's ASCII bytes, big-endian. Zero for none. */
export function potTagField(tag: string | undefined): Fr {
  if (!tag) return Fr.ZERO
  if (!TAG_RE.test(tag) || tag.length >= Fr.SIZE_IN_BYTES) throw new Error(`invalid tag ${tag}`)
  const bytes = Buffer.alloc(Fr.SIZE_IN_BYTES)
  Buffer.from(tag, "ascii").copy(bytes, Fr.SIZE_IN_BYTES - tag.length)
  return Fr.fromBuffer(bytes)
}

/** The tag a `Joined` event claims, undefined for none or one that is no tag. */
export function potTagOf(field: Fr): string | undefined {
  const bytes = field.toBuffer()
  const tag = bytes.subarray(bytes.findIndex((b) => b !== 0)).toString("ascii")
  return !field.isZero() && TAG_RE.test(tag) ? tag : undefined
}

function compareFields(a: Fr, b: Fr): number {
  const x = a.toBigInt()
  const y = b.toBigInt()
  return x < y ? -1 : x > y ? 1 : 0
}
