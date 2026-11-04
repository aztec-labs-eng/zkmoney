import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  DOM_SEP__POT_CONFIG,
  DOM_SEP__POT_INVITE,
  DOM_SEP__POT_PROPOSAL,
  DOM_SEP__POT_ROWS,
} from "@obsidion/core/constants"

/** The pot contract's sizes (`pot/lib` in `@obsidion/contracts`). */
export const POT_MAX_MEMBERS = 16
export const POT_MAX_ROWS = POT_MAX_MEMBERS - 1
export const POT_MAX_PAYMENTS = 2

/** One friend's seat: the L2 address their tag resolves to, or a link's invitee. */
export interface PotRow {
  invitee: Fr
  /** A tag row's tag; a link row's note on who it is for. */
  label: Fr
}

/** The pot's terms. Their hash is the instance's immutables hash. */
export interface PotConfig {
  creator: AztecAddress
  token: AztecAddress
  minContribution: bigint
  threshold: number
  /** The creator plus one per row. */
  maxMembers: number
  /** Unix seconds from which only withdrawals land. */
  refundAt: bigint
  rowsHash: Fr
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

/** A proposal as the contract takes it: changes by increasing account, zero-padded. */
export interface PotProposalArgs {
  salt: Fr
  valid_until: bigint
  close: boolean
  accounts: AztecAddress[]
  credits: bigint[]
  debits: bigint[]
  recipients: AztecAddress[]
  amounts: bigint[]
}

function paddedRows(rows: PotRow[]): PotRow[] {
  if (rows.length > POT_MAX_ROWS) throw new Error(`a pot has at most ${POT_MAX_ROWS} rows`)
  const empty: PotRow = { invitee: Fr.ZERO, label: Fr.ZERO }
  return [...rows, ...Array<PotRow>(POT_MAX_ROWS - rows.length).fill(empty)]
}

/** The rows as `open` takes them, zero-padded. */
export function potRowArrays(rows: PotRow[]): { invitees: Fr[]; labels: Fr[] } {
  const padded = paddedRows(rows)
  return { invitees: padded.map((row) => row.invitee), labels: padded.map((row) => row.label) }
}

export function potRowsHash(rows: PotRow[]): Promise<Fr> {
  return poseidon2HashWithSeparator(
    paddedRows(rows).flatMap((row) => [row.invitee, row.label]),
    DOM_SEP__POT_ROWS,
  )
}

/** A link row's invitee. Only the holder of the link knows `inviteSecret`. */
export function potLinkInvitee(inviteSecret: Fr): Promise<Fr> {
  return poseidon2HashWithSeparator([inviteSecret], DOM_SEP__POT_INVITE)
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
      config.rowsHash,
    ],
    DOM_SEP__POT_CONFIG,
  )
}

export function potProposalArgs(proposal: PotProposal): PotProposalArgs {
  if (proposal.changes.length > POT_MAX_MEMBERS)
    throw new Error(`a proposal changes at most ${POT_MAX_MEMBERS} balances`)
  if (proposal.payments.length > POT_MAX_PAYMENTS)
    throw new Error(`a proposal makes at most ${POT_MAX_PAYMENTS} payments`)
  const changes = [...proposal.changes].sort((a, b) =>
    compareFields(a.account.toField(), b.account.toField()),
  )
  const changePad = POT_MAX_MEMBERS - changes.length
  const paymentPad = POT_MAX_PAYMENTS - proposal.payments.length
  return {
    salt: proposal.salt,
    valid_until: proposal.validUntil,
    close: proposal.close,
    accounts: [
      ...changes.map((c) => c.account),
      ...Array<AztecAddress>(changePad).fill(AztecAddress.ZERO),
    ],
    credits: [...changes.map((c) => c.credit), ...Array<bigint>(changePad).fill(0n)],
    debits: [...changes.map((c) => c.debit), ...Array<bigint>(changePad).fill(0n)],
    recipients: [
      ...proposal.payments.map((p) => p.recipient),
      ...Array<AztecAddress>(paymentPad).fill(AztecAddress.ZERO),
    ],
    amounts: [...proposal.payments.map((p) => p.amount), ...Array<bigint>(paymentPad).fill(0n)],
  }
}

export function potProposalHash(args: PotProposalArgs): Promise<Fr> {
  return poseidon2HashWithSeparator(
    [
      args.salt,
      new Fr(args.valid_until),
      new Fr(args.close ? 1n : 0n),
      ...args.accounts.map((a) => a.toField()),
      ...args.credits.map((v) => new Fr(v)),
      ...args.debits.map((v) => new Fr(v)),
      ...args.recipients.map((a) => a.toField()),
      ...args.amounts.map((v) => new Fr(v)),
    ],
    DOM_SEP__POT_PROPOSAL,
  )
}

/** The approvers as `execute` takes them: increasing, zero-padded. */
export function potApprovers(accounts: AztecAddress[]): AztecAddress[] {
  if (accounts.length > POT_MAX_MEMBERS) throw new Error(`at most ${POT_MAX_MEMBERS} approvers`)
  const sorted = [...accounts].sort((a, b) => compareFields(a.toField(), b.toField()))
  return [
    ...sorted,
    ...Array<AztecAddress>(POT_MAX_MEMBERS - sorted.length).fill(AztecAddress.ZERO),
  ]
}

/** `threshold` approvals once that many members are seated, every member's before. */
export function potApprovalMet(approvals: number, threshold: number, members: number): boolean {
  return approvals >= Math.min(threshold, members)
}

function compareFields(a: Fr, b: Fr): number {
  const x = a.toBigInt()
  const y = b.toBigInt()
  return x < y ? -1 : x > y ? 1 : 0
}
