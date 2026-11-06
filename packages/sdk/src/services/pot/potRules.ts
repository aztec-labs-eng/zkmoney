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

export const POT_MAX_MEMBERS = 11
export const POT_MAX_INVITES = POT_MAX_MEMBERS - 1
export const POT_MAX_PAYMENTS = 2

/** The pot's terms. */
export interface PotConfig {
  creator: AztecAddress
  token: AztecAddress
  minContribution: bigint
  threshold: number
  /** The creator plus one per invite. */
  maxMembers: number
  /** Unix seconds from which the pot only refunds. */
  expiresAt: bigint
  invitesHash: Fr
}

/** A config as `open` takes it. */
export interface PotConfigArgs {
  creator: AztecAddress
  token: AztecAddress
  min_contribution: bigint
  threshold: number
  max_members: number
  expires_at: bigint
  invites_hash: Fr
}

export interface PotPayment {
  recipient: AztecAddress
  amount: bigint
}

/** Pays from the pot as a whole, closes it, or both. */
export interface PotProposal {
  salt: Fr
  validUntil: bigint
  close: boolean
  payments: PotPayment[]
}

/** A proposal as `propose` and `execute` take it: payments zero-padded. */
export interface PotProposalArgs {
  salt: Fr
  valid_until: bigint
  close: boolean
  payments: PotPayment[]
}

const NO_PAYMENT: PotPayment = { recipient: AztecAddress.ZERO, amount: 0n }

function padded<T>(items: T[], length: number, pad: T, what: string): T[] {
  if (items.length > length) throw new Error(`a pot takes at most ${length} ${what}`)
  return [...items, ...Array<T>(length - items.length).fill(pad)]
}

/** The invitees, each a `potLinkInvitee`, as `open` and `join` take them, zero-padded. */
export function potInvitesArgs(invitees: Fr[]): Fr[] {
  return padded(invitees, POT_MAX_INVITES, Fr.ZERO, "invites")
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
    creator: config.creator,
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
    close: proposal.close,
    payments: padded(proposal.payments, POT_MAX_PAYMENTS, NO_PAYMENT, "payments"),
  }
}

/** Hashes the proposal's Noir serialization. */
export function potProposalHash(args: PotProposalArgs): Promise<Fr> {
  return poseidon2HashWithSeparator(
    [
      args.salt,
      new Fr(args.valid_until),
      new Fr(args.close ? 1n : 0n),
      ...args.payments.flatMap((p) => [p.recipient.toField(), new Fr(p.amount)]),
    ],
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

/** A member as its share note records it: the invite it claimed, zero for the creator. */
export interface PotMember {
  account: AztecAddress
  invitee: Fr
}

/**
 * The roster as `close_down` takes it: the creator, then the account that claimed each invite,
 * zero where none did.
 */
export function potRoster(
  creator: AztecAddress,
  invitees: Fr[],
  members: PotMember[],
): AztecAddress[] {
  const invites = potInvitesArgs(invitees)
  const roster = [creator, ...Array<AztecAddress>(POT_MAX_INVITES).fill(AztecAddress.ZERO)]
  for (const member of members) {
    if (member.account.equals(creator)) continue
    const slot = invites.findIndex((invite) => !invite.isZero() && invite.equals(member.invitee))
    if (slot < 0) throw new Error("a member holds an invite the pot does not list")
    if (roster[slot + 1]?.isZero() === false) throw new Error("two members hold one invite")
    roster[slot + 1] = member.account
  }
  return roster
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
