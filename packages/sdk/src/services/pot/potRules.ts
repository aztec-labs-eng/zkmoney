/**
 * The pot's rules (`pot/lib` in `@obsidion/contracts`): the hashes its links and proposals
 * commit to, the argument layouts its calls take and the results its reads return, and its refund.
 * Domain types are camelCase; each `pot*Args` maps one to the snake_case shape the binding takes.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { DOM_SEP__POT_LINK, DOM_SEP__POT_PROPOSAL, isWireTag } from "@obsidion/core/constants"

/** One member per invite. */
export const POT_MAX_MEMBERS = 8

const LABEL_FIELDS = 2
const LABEL_FIELD_BYTES = 31
/** The longest proposal label, in UTF-8 bytes. */
export const POT_LABEL_MAX_BYTES = LABEL_FIELDS * LABEL_FIELD_BYTES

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

/** A config as `get_config` returns it. */
export interface PotConfigResult extends Omit<PotConfigArgs, "threshold" | "max_members"> {
  threshold: bigint
  max_members: bigint
}

/** A payment out of the pot as a whole. */
export interface PotProposal {
  salt: Fr
  validUntil: bigint
  recipient: AztecAddress
  amount: bigint
  /** What the payment is for; "" for nothing. */
  label: string
}

/** A proposal as `propose` and `execute` take it. */
export interface PotProposalArgs {
  salt: Fr
  valid_until: bigint
  recipient: AztecAddress
  amount: bigint
  label: Fr[]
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

export function potConfigOf(result: PotConfigResult): PotConfig {
  return {
    token: result.token,
    transferCap: result.transfer_cap,
    minContribution: result.min_contribution,
    threshold: Number(result.threshold),
    maxMembers: Number(result.max_members),
    expiresAt: result.expires_at,
  }
}

export function potProposalArgs(proposal: PotProposal): PotProposalArgs {
  return {
    salt: proposal.salt,
    valid_until: proposal.validUntil,
    recipient: proposal.recipient,
    amount: proposal.amount,
    label: potLabelFields(proposal.label),
  }
}

/** Hashes the proposal's Noir serialization. */
export function potProposalHash(args: PotProposalArgs): Promise<Fr> {
  return poseidon2HashWithSeparator(
    [
      args.salt,
      new Fr(args.valid_until),
      args.recipient.toField(),
      new Fr(args.amount),
      ...args.label,
    ],
    DOM_SEP__POT_PROPOSAL,
  )
}

/** `Proposal.label`: the label's UTF-8 bytes, 31 to a field, zero-padded at the end. */
export function potLabelFields(label: string): Fr[] {
  const utf8 = Buffer.from(label, "utf8")
  if (utf8.length > POT_LABEL_MAX_BYTES) {
    throw new Error(`a label takes at most ${POT_LABEL_MAX_BYTES} bytes`)
  }
  const bytes = Buffer.alloc(POT_LABEL_MAX_BYTES)
  utf8.copy(bytes)
  return Array.from({ length: LABEL_FIELDS }, (_, i) => {
    const chunk = bytes.subarray(i * LABEL_FIELD_BYTES, (i + 1) * LABEL_FIELD_BYTES)
    return Fr.fromBuffer(Buffer.concat([Buffer.alloc(1), chunk]))
  })
}

/** The label `fields` hold, undefined unless `potLabelFields` makes exactly them. */
export function potLabelOf(fields: bigint[]): string | undefined {
  if (fields.length !== LABEL_FIELDS) return undefined
  const bytes = Buffer.concat(fields.map((f) => new Fr(f).toBuffer().subarray(1)))
  let end = bytes.length
  while (end > 0 && bytes[end - 1] === 0) end--
  let label: string
  try {
    label = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, end))
  } catch {
    return undefined
  }
  return potLabelFields(label).every((f, i) => f.toBigInt() === fields[i]) ? label : undefined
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

/** `join`'s `tag`: the tag's ASCII bytes, big-endian. Zero for none. */
export function potTagField(tag: string | undefined): Fr {
  if (!tag) return Fr.ZERO
  if (!isWireTag(tag)) throw new Error(`invalid tag ${tag}`)
  const bytes = Buffer.alloc(Fr.SIZE_IN_BYTES)
  Buffer.from(tag, "ascii").copy(bytes, Fr.SIZE_IN_BYTES - tag.length)
  return Fr.fromBuffer(bytes)
}

/** The tag a `Joined` event claims, undefined for none or one that is no tag. */
export function potTagOf(field: Fr): string | undefined {
  const bytes = field.toBuffer()
  const tag = bytes.subarray(bytes.findIndex((b) => b !== 0)).toString("ascii")
  return !field.isZero() && isWireTag(tag) ? tag : undefined
}

/** A share note as `get_members` returns it. Event and utility fields decode as bigints. */
export interface PotShareNote {
  account: AztecAddress
  shares: bigint
}

export interface PotJoinedEvent {
  account: AztecAddress
  amount: bigint
  tag: bigint
}

export interface PotProposedEvent {
  proposal_hash: bigint
  proposer: AztecAddress
  salt: bigint
  valid_until: bigint
  recipient: AztecAddress
  amount: bigint
  label: bigint[]
}

export interface PotMember {
  /** The invite the member claimed. */
  invitee: Fr
  account: AztecAddress
  /** One per unit paid in; none once refunded. */
  shares: bigint
  /** What the member's `Joined` event claims. A reader checks it against the Registry. */
  tag?: string
}

/** A proposal as the pot's events tell it. */
export interface PotProposalSeen extends PotProposal {
  hash: Fr
  proposer: AztecAddress
  executed: boolean
  /** Not executed, and the anchor is before both its `validUntil` and the pot's expiry. */
  live: boolean
}

/** One member per claimed invite, in invite order. `invitees` and `notes` are `open`'s slots. */
export function potMembers(
  invitees: Fr[],
  notes: (PotShareNote | undefined)[],
  joined: PotJoinedEvent[],
): PotMember[] {
  const tags = new Map(
    joined.map(({ account, tag }) => [account.toString(), potTagOf(new Fr(tag))]),
  )
  return notes.flatMap((note, i) =>
    note
      ? [
          {
            invitee: invitees[i]!,
            account: note.account,
            shares: note.shares,
            tag: tags.get(note.account.toString()),
          },
        ]
      : [],
  )
}

/**
 * Each proposal once, the first event found for it, at an anchor of `anchorTime`. One whose label
 * does not read back is left out: no wallet writes one, so none approves it.
 */
export function potProposals(
  proposed: PotProposedEvent[],
  executed: bigint[],
  anchorTime: bigint,
  expiresAt: bigint,
): PotProposalSeen[] {
  const ran = new Set(executed)
  const seen = new Set<bigint>()
  return proposed.flatMap((p) => {
    const label = potLabelOf(p.label)
    if (label === undefined || seen.has(p.proposal_hash)) return []
    seen.add(p.proposal_hash)
    const isExecuted = ran.has(p.proposal_hash)
    return [
      {
        hash: new Fr(p.proposal_hash),
        proposer: p.proposer,
        salt: new Fr(p.salt),
        validUntil: p.valid_until,
        recipient: p.recipient,
        amount: p.amount,
        label,
        executed: isExecuted,
        live: !isExecuted && anchorTime < p.valid_until && anchorTime < expiresAt,
      },
    ]
  })
}

function compareFields(a: Fr, b: Fr): number {
  const x = a.toBigInt()
  const y = b.toBigInt()
  return x < y ? -1 : x > y ? 1 : 0
}
