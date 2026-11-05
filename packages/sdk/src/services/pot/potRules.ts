/**
 * The pot's rules (`pot/lib` in `@obsidion/contracts`): the hashes its address and approvals
 * commit to, the argument layouts its calls take, and its approval rule. Domain types are
 * camelCase; each `pot*Args` maps one to the snake_case shape the binding takes.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  DOM_SEP__POT_CONFIG,
  DOM_SEP__POT_LINK,
  DOM_SEP__POT_PROPOSAL,
  DOM_SEP__POT_INVITES,
} from "@obsidion/core/constants"

export const POT_MAX_MEMBERS = 16
export const POT_MAX_INVITES = POT_MAX_MEMBERS - 1
export const POT_MAX_PAYMENTS = 2

export const POT_TAG_INVITE = 1
export const POT_LINK_INVITE = 2

export interface PotInvite {
  kind: typeof POT_TAG_INVITE | typeof POT_LINK_INVITE
  /** The tag's L2 address, or the link's `potLinkInvitee`. */
  invitee: Fr
  /** The tag, or the creator's note on who the link is for. */
  label: Fr
}

/** An invite as `open` and `join` take it; padding has kind 0. */
export interface PotInviteArgs {
  kind: number
  invitee: Fr
  label: Fr
}

/** The pot's terms. Their hash is the instance's immutables hash. */
export interface PotConfig {
  creator: AztecAddress
  token: AztecAddress
  minContribution: bigint
  threshold: number
  /** The creator plus one per invite. */
  maxMembers: number
  /** Unix seconds from which only withdrawals land. */
  refundAt: bigint
  invitesHash: Fr
}

/** A config as `open` takes it. */
export interface PotConfigArgs {
  creator: AztecAddress
  token: AztecAddress
  min_contribution: bigint
  threshold: number
  max_members: number
  refund_at: bigint
  invites_hash: Fr
}

export interface PotChange {
  account: AztecAddress
  credit: bigint
  debit: bigint
}

export interface PotPayment {
  recipient: AztecAddress
  amount: bigint
}

export interface PotProposal {
  salt: Fr
  validUntil: bigint
  close: boolean
  changes: PotChange[]
  payments: PotPayment[]
}

/** A proposal as `propose` and `execute` take it: changes by increasing account, zero-padded. */
export interface PotProposalArgs {
  salt: Fr
  valid_until: bigint
  close: boolean
  changes: PotChange[]
  payments: PotPayment[]
}

const NO_INVITE: PotInviteArgs = { kind: 0, invitee: Fr.ZERO, label: Fr.ZERO }
const NO_CHANGE: PotChange = { account: AztecAddress.ZERO, credit: 0n, debit: 0n }
const NO_PAYMENT: PotPayment = { recipient: AztecAddress.ZERO, amount: 0n }

function padded<T>(items: T[], length: number, pad: T, what: string): T[] {
  if (items.length > length) throw new Error(`a pot takes at most ${length} ${what}`)
  return [...items, ...Array<T>(length - items.length).fill(pad)]
}

export function potTagInvite(account: AztecAddress, tag: Fr): PotInvite {
  return { kind: POT_TAG_INVITE, invitee: account.toField(), label: tag }
}

export async function potLinkInvite(inviteSecret: Fr, note: Fr): Promise<PotInvite> {
  return { kind: POT_LINK_INVITE, invitee: await potLinkInvitee(inviteSecret), label: note }
}

/** The invites as `open` and `join` take them, zero-padded. */
export function potInvitesArgs(invites: PotInvite[]): PotInviteArgs[] {
  return padded<PotInviteArgs>(invites, POT_MAX_INVITES, NO_INVITE, "invites")
}

export function potInvitesHash(invites: PotInvite[]): Promise<Fr> {
  return poseidon2HashWithSeparator(
    potInvitesArgs(invites).flatMap((invite) => [
      new Fr(invite.kind),
      invite.invitee,
      invite.label,
    ]),
    DOM_SEP__POT_INVITES,
  )
}

/** A link invite's invitee. Only the holder of the link knows `inviteSecret`. */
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
    refund_at: config.refundAt,
    invites_hash: config.invitesHash,
  }
}

export function potConfigHash(config: PotConfig): Promise<Fr> {
  return poseidon2HashWithSeparator(
    [
      config.creator.toField(),
      config.token.toField(),
      new Fr(config.minContribution),
      new Fr(config.threshold),
      new Fr(config.maxMembers),
      new Fr(config.refundAt),
      config.invitesHash,
    ],
    DOM_SEP__POT_CONFIG,
  )
}

export function potProposalArgs(proposal: PotProposal): PotProposalArgs {
  const changes = [...proposal.changes].sort((a, b) =>
    compareFields(a.account.toField(), b.account.toField()),
  )
  return {
    salt: proposal.salt,
    valid_until: proposal.validUntil,
    close: proposal.close,
    changes: padded(changes, POT_MAX_MEMBERS, NO_CHANGE, "changes"),
    payments: padded(proposal.payments, POT_MAX_PAYMENTS, NO_PAYMENT, "payments"),
  }
}

export function potProposalHash(args: PotProposalArgs): Promise<Fr> {
  const { changes, payments } = args
  return poseidon2HashWithSeparator(
    [
      args.salt,
      new Fr(args.valid_until),
      new Fr(args.close ? 1n : 0n),
      ...changes.map((c) => c.account.toField()),
      ...changes.map((c) => new Fr(c.credit)),
      ...changes.map((c) => new Fr(c.debit)),
      ...payments.map((p) => p.recipient.toField()),
      ...payments.map((p) => new Fr(p.amount)),
    ],
    DOM_SEP__POT_PROPOSAL,
  )
}

/** The approvers as `execute` takes them: increasing, zero-padded. */
export function potApprovers(accounts: AztecAddress[]): AztecAddress[] {
  const sorted = [...accounts].sort((a, b) => compareFields(a.toField(), b.toField()))
  return padded(sorted, POT_MAX_MEMBERS, AztecAddress.ZERO, "approvers")
}

/** `threshold` approvals once the pot has that many members, every member's before. */
export function potApprovalMet(approvals: number, threshold: number, members: number): boolean {
  return approvals >= Math.min(threshold, members)
}

function compareFields(a: Fr, b: Fr): number {
  const x = a.toBigInt()
  const y = b.toBigInt()
  return x < y ? -1 : x > y ? 1 : 0
}
