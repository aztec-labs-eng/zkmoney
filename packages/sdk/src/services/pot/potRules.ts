/**
 * The pot's rules (`pot/lib` in `@obsidion/contracts`): the hashes its invites and approvals
 * commit to, the argument layouts its calls take, its approval rule and its refund. Domain types are
 * camelCase; each `pot*Args` maps one to the snake_case shape the binding takes.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  DOM_SEP__POT_LINK,
  DOM_SEP__POT_PROPOSAL,
  DOM_SEP__POT_INVITES,
} from "@obsidion/core/constants"

/** One member per invite. */
export const POT_MAX_MEMBERS = 8

/** The pot's terms. */
export interface PotConfig {
  token: AztecAddress
  minContribution: bigint
  threshold: number
  /** One per invite. */
  maxMembers: number
  /** Unix seconds from which the pot only refunds. */
  expiresAt: bigint
  invitesHash: Fr
}

/** A config as `open` takes it. */
export interface PotConfigArgs {
  token: AztecAddress
  min_contribution: bigint
  threshold: number
  max_members: number
  expires_at: bigint
  invites_hash: Fr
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

/** The invitees, each a `potLinkInvitee`, as `open` and `join` take them, zero-padded. */
export function potInvitesArgs(invitees: Fr[]): Fr[] {
  return padded(invitees, POT_MAX_MEMBERS, Fr.ZERO, "invites")
}

export function potInvitesHash(invitees: Fr[]): Promise<Fr> {
  return poseidon2HashWithSeparator(potInvitesArgs(invitees), DOM_SEP__POT_INVITES)
}

/** An invite's invitee. Only the holder of its link knows `inviteSecret`. */
export function potLinkInvitee(inviteSecret: Fr): Promise<Fr> {
  return poseidon2HashWithSeparator([inviteSecret], DOM_SEP__POT_LINK)
}

export function potConfigArgs(config: PotConfig): PotConfigArgs {
  return {
    token: config.token,
    min_contribution: config.minContribution,
    threshold: config.threshold,
    max_members: config.maxMembers,
    expires_at: config.expiresAt,
    invites_hash: config.invitesHash,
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

export function potApprovalMet(approvals: number, threshold: number): boolean {
  return approvals >= threshold
}

/** A member as its share note records it: the invite it claimed. */
export interface PotMember {
  account: AztecAddress
  invitee: Fr
}

/** `close_down`'s arguments: the invites, and the account that claimed each, zero if none did. */
export interface PotCloseDownArgs {
  members: AztecAddress[]
  invites: Fr[]
}

export function potCloseDownArgs(invitees: Fr[], members: PotMember[]): PotCloseDownArgs {
  const invites = potInvitesArgs(invitees)
  const accounts = Array<AztecAddress>(POT_MAX_MEMBERS).fill(AztecAddress.ZERO)
  for (const member of members) {
    const index = invites.findIndex((invite) => !invite.isZero() && invite.equals(member.invitee))
    if (index < 0) throw new Error("a member holds an invite the pot does not list")
    if (accounts[index]?.isZero() === false) throw new Error("two members hold one invite")
    accounts[index] = member.account
  }
  return { members: accounts, invites }
}

/**
 * What `shares` of `totalShares` take of `balance` when they leave: the floor of their part, as
 * `withdraw` pays it.
 */
export function potRefund(shares: bigint, totalShares: bigint, balance: bigint): bigint {
  if (shares < 0n || balance < 0n || shares > totalShares || totalShares === 0n) {
    throw new Error("a refund takes shares of a nonzero total and a balance")
  }
  return (shares * balance) / totalShares
}

function compareFields(a: Fr, b: Fr): number {
  const x = a.toBigInt()
  const y = b.toBigInt()
  return x < y ? -1 : x > y ? 1 : 0
}
