/**
 * Pure rules behind the pot composers and the approval list: grouping signatures into proposals,
 * the default debits and shares, the signer-side solvency check, and how a proposal reads.
 */
import {
  potProposalFromWire,
  potProposalProblem,
  type PotArrival,
  type PotProposal,
} from "@obsidion/sdk"
import type { SplitLinkStatus, SplitPayoutMode } from "@obsidion/core/types"
import type { PotSignatureRow } from "@obsidion/front-core"

export interface PotProposalGroup {
  hash: string
  proposal: PotProposal
  bundleId?: string
  /** Distinct signer slots, ascending. */
  signers: number[]
  rows: PotSignatureRow[]
  /** The earliest signer: who asked. */
  proposer: number
  proposedAt: number
}

/** Signatures grouped by proposal, newest first. A row whose proposal is malformed is dropped. */
export function groupPotProposals(
  rows: PotSignatureRow[],
  memberCount: number,
): PotProposalGroup[] {
  const byHash = new Map<string, PotSignatureRow[]>()
  for (const row of rows) {
    const key = row.proposalHash.toLowerCase()
    byHash.set(key, [...(byHash.get(key) ?? []), row])
  }
  const groups: PotProposalGroup[] = []
  for (const [hash, list] of byHash) {
    let proposal: PotProposal
    try {
      proposal = potProposalFromWire(list[0]!.proposal)
    } catch {
      continue
    }
    if (potProposalProblem(proposal, memberCount)) continue
    const first = [...list].sort((a, b) => a.receivedAt - b.receivedAt)[0]!
    const bundleId = list.find((r) => r.bundleId)?.bundleId
    groups.push({
      hash,
      proposal,
      ...(bundleId ? { bundleId } : {}),
      signers: [...new Set(list.map((r) => r.memberIndex))].sort((a, b) => a - b),
      rows: list,
      proposer: first.memberIndex,
      proposedAt: first.receivedAt,
    })
  }
  return groups.sort((a, b) => b.proposedAt - a.proposedAt)
}

export function approvalsNeeded(mode: SplitPayoutMode, threshold: number): number {
  return mode === "creator-only" ? 1 : threshold
}

/** Creator-only pots need the creator's signature; the rest need `threshold` of them. */
export function isApproved(signers: number[], mode: SplitPayoutMode, threshold: number): boolean {
  return mode === "creator-only" ? signers.includes(0) : signers.length >= threshold
}

/** `total` split over `weights` by largest remainder (equal when every weight is zero). */
export function largestRemainder(weights: bigint[], total: bigint): bigint[] {
  if (weights.length === 0) return []
  const w = weights.some((v) => v > 0n) ? weights : weights.map(() => 1n)
  const sum = w.reduce((a, b) => a + b, 0n)
  const base = w.map((v) => (total * v) / sum)
  const rems = w.map((v, i) => ({ i, rem: (total * v) % sum }))
  let left = total - base.reduce((a, b) => a + b, 0n)
  rems.sort((a, b) => (a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1))
  for (const { i } of rems) {
    if (left <= 0n) break
    base[i]! += 1n
    left -= 1n
  }
  return base
}

/** A payment's default debits: pro rata to the slots, never past what they hold. */
export function defaultPotDebits(slots: bigint[], amount: bigint): bigint[] {
  const held = slots.reduce((a, b) => a + b, 0n)
  return largestRemainder(slots, amount < held ? amount : held).map((d, i) =>
    slots[i]! > 0n ? d : 0n,
  )
}

export type PotSplit = "added" | "equal"

/** Shares of `payable`: in proportion to what each member added, or equal. */
export function defaultPotShares(split: PotSplit, added: bigint[], payable: bigint): bigint[] {
  if (payable <= 0n) return added.map(() => 0n)
  return largestRemainder(split === "equal" ? added.map(() => 1n) : added, payable)
}

/**
 * `shares` moved onto whole cents, same total, so every share reads exactly as it is paid. Cents go
 * by largest remainder; dust under a cent stays on the largest share.
 */
export function centShares(shares: bigint[], decimals: number): bigint[] {
  const step = 10n ** BigInt(Math.max(0, decimals - 2))
  const total = shares.reduce((a, b) => a + b, 0n)
  if (shares.length === 0 || total <= 0n) return shares
  const out = largestRemainder(shares, total / step).map((c) => c * step)
  const dust = total - out.reduce((a, b) => a + b, 0n)
  if (dust > 0n) {
    const top = out.reduce((best, v, i) => (v > out[best]! ? i : best), 0)
    out[top]! += dust
  }
  return out
}

/** What a move into or out of a pot that saves usually takes. */
export const POT_MOVE_MINUTES = 40
export const POT_MOVE_ETA = `Usually about ${POT_MOVE_MINUTES} min`

export interface PotFunds {
  /** What the pot holds that a run can move now, parked arrivals included. */
  spendable: bigint
  /** Credits not yet pushed. */
  pending: bigint
  slots: bigint[]
  /** A pot that saves: parked arrivals not credited yet, which a run counts first. */
  credits: PotArrival[]
  /** Approved actions run so far. */
  actions?: number
}

const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n)

const creditKey = (a: PotArrival) => `${a.memberIndex}:${a.leafIndex}:${a.amount}`

/** Each slot as a run sees it once it has counted every parked arrival. */
export function potSlotsWithCredits(funds: Pick<PotFunds, "slots" | "credits">): bigint[] {
  const slots = [...funds.slots]
  for (const a of funds.credits) slots[a.memberIndex] = (slots[a.memberIndex] ?? 0n) + a.amount
  return slots
}

/** What a close, refund or sweep's signers must name as `slotsTotal` when it counts `credits`. */
export function potSlotsTotal(funds: Pick<PotFunds, "slots">, credits: PotArrival[] = []): bigint {
  return sum(funds.slots) + sum(credits.map((a) => a.amount))
}

/** What `p` sends out of the pot as payments: its legs and its burn. */
const outflowOf = (p: PotProposal) => sum(p.legs.map((leg) => leg.amount)) + (p.out?.amount ?? 0n)

/**
 * Why the pot cannot cover `p`, or null. Slots and payouts are claims, not money, so a proposal is
 * signed only if what the pot holds still covers every claim after it runs. A close, refund or
 * sweep also names the slot sum and action count its signers saw, counting the arrivals it credits
 * first, and runs only against them. An arrival already credited is in the slots; one this wallet
 * has not seen makes the sum disagree.
 */
export function potShortfall(
  p: PotProposal,
  funds: PotFunds,
  fmt: (v: bigint) => string,
): string | null {
  const outflow = outflowOf(p)
  const open = new Set(funds.credits.map(creditKey))
  const counted = (p.credits ?? []).filter((a) => open.has(creditKey(a)))
  if (
    (p.action === "close" || p.action === "refund" || p.action === "sweep") &&
    (p.slotsTotal !== potSlotsTotal(funds, counted) ||
      (p.approvedActions ?? 0) !== (funds.actions ?? 0))
  ) {
    return counted.length < (p.credits?.length ?? 0)
      ? "Your wallet hasn't seen every add in this yet. Try again in a minute."
      : "The pot changed since this was proposed. Propose it again."
  }
  const slots = sum(potSlotsWithCredits(funds))
  switch (p.action) {
    case "pay": {
      if (funds.spendable < outflow) return `The pot holds ${fmt(funds.spendable)}.`
      // A burn must come out of the slots in full; adds this wallet has not scanned leave it short.
      if (p.out && sum(p.debits) !== p.out.amount) {
        return "Your wallet hasn't seen every add in this yet. Try again in a minute."
      }
      const slotsAfter = slots - sum(p.debits)
      if (funds.spendable - outflow < slotsAfter + funds.pending) {
        return "That would leave less in the pot than members have added."
      }
      return null
    }
    case "close": {
      const payable = funds.spendable - funds.pending
      if (outflow + sum(p.shares) !== payable) return `Amounts must add up to ${fmt(payable)}.`
      return null
    }
    case "refund": {
      const need = funds.pending + slots + sum(p.shares)
      if (funds.spendable < need) return `The pot needs ${fmt(need)} to refund everyone.`
      return null
    }
    case "sweep":
      if (funds.spendable - outflow < funds.pending + sum(p.shares)) {
        return `The pot holds ${fmt(funds.spendable - funds.pending)} to send back.`
      }
      return null
    default:
      return null
  }
}

/** Who a payment pays: its legs' recipients, or the member or outsider its burn names. */
export function potPaymentRecipients(p: PotProposal, members: string[]): string[] {
  const build = p.out?.build
  const burn = build?.member
    ? members[build.member.memberIndex]
    : build?.outsider
    ? build.outsider.recipient
    : undefined
  return [...p.legs.map((leg) => leg.to.toString()), ...(burn ? [burn] : [])]
}

const VERBS = {
  imperative: {
    pay: "Pay",
    payOut: "Pay out",
    close: "close",
    refund: "Refund everyone",
    send: "Send",
    cancel: "Cancel a proposal",
  },
  gerund: {
    pay: "paying",
    payOut: "paying out",
    close: "closing",
    refund: "refunding everyone",
    send: "sending",
    cancel: "cancelling a proposal",
  },
  past: {
    pay: "paid",
    payOut: "paid out",
    close: "closed",
    refund: "refunded everyone",
    send: "sent",
    cancel: "cancelled a proposal",
  },
}

export type PotProposalForm = keyof typeof VERBS

/**
 * The proposal in words: "Pay @maya $600", "Pay out $1,240 and close". `gerund` and `past` give
 * "paying @maya $600" and "paid @maya $600" for a sentence around it.
 */
export function describePotProposal(
  p: PotProposal,
  who: (address: string) => string,
  fmt: (v: bigint) => string,
  members: string[] = [],
  form: PotProposalForm = "imperative",
): string {
  const v = VERBS[form]
  switch (p.action) {
    case "pay": {
      const legs = p.legs.map((leg) => `${v.pay} ${who(leg.to.toString())} ${fmt(leg.amount)}`)
      const [burnTo] = potPaymentRecipients({ ...p, legs: [] }, members)
      if (p.out) legs.push(`${v.pay} ${burnTo ? who(burnTo) : "someone"} ${fmt(p.out.amount)}`)
      return legs.join(" and ")
    }
    case "close":
      return `${v.payOut} ${fmt(sum(p.shares) + outflowOf(p))} and ${v.close}`
    case "refund":
      return v.refund
    case "sweep":
      return `${v.send} ${fmt(sum(p.shares) + outflowOf(p))} of late money back`
    case "cancel":
      return v.cancel
  }
}

/** Proposals a run or a cancel made obsolete: their nullifier is pushed, yet they never ran. */
function supersededBy(groups: PotProposalGroup[], executed: Set<string>): Set<string> {
  const out = new Set<string>()
  for (const g of groups) {
    if (!executed.has(g.hash) || !g.proposal.supersedes) continue
    out.add(g.proposal.supersedes.toString().toLowerCase())
  }
  return out
}

/** The approved close or refund that ended the pot, as this device knows it. */
export function endingProposal(
  ended: SplitLinkStatus["ended"],
  groups: PotProposalGroup[],
  executed: Set<string>,
): PotProposalGroup | undefined {
  if (!ended) return undefined
  const action = ended === "closed" ? "close" : "refund"
  const dead = supersededBy(groups, executed)
  return groups.find(
    (g) => g.proposal.action === action && executed.has(g.hash) && !dead.has(g.hash),
  )
}

/**
 * What each member got when the pot ended: a close's shares; a refund's extras on top of what each
 * member had added, net of what payments took from their slot.
 */
export function payoutAmounts(
  status: Pick<SplitLinkStatus, "memberCount" | "contributions" | "pendingPayouts" | "ended">,
  groups: PotProposalGroup[],
  executed: Set<string>,
): bigint[] {
  const ending = endingProposal(status.ended, groups, executed)
  const n = status.memberCount
  if (ending?.proposal.action === "close") return ending.proposal.shares.slice(0, n)
  if (status.ended === "refunded") {
    const debited = Array.from({ length: n }, () => 0n)
    for (const g of groups) {
      if (g.proposal.action !== "pay" || !executed.has(g.hash)) continue
      g.proposal.debits.forEach((d, i) => (debited[i]! += d))
    }
    return Array.from({ length: n }, (_, i) => {
      const added = sum(
        status.contributions.filter((c) => c.memberIndex === i).map((c) => c.amount),
      )
      const base = added > debited[i]! ? added - debited[i]! : 0n
      return base + (ending?.proposal.shares[i] ?? 0n)
    })
  }
  return Array.from({ length: n }, (_, i) =>
    sum(status.pendingPayouts.filter((p) => p.memberIndex === i).map((p) => p.amount)),
  )
}
