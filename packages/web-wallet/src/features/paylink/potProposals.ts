/**
 * Pure rules behind the pot composers and the approval list: grouping signatures into proposals,
 * the default debits and shares, the signer-side solvency check, and how a proposal reads.
 */
import { potProposalFromWire, potProposalProblem, type PotProposal } from "@obsidion/sdk"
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

/** Each member's money in the pot: their slot plus deposits by address matched to them. */
export function potAddedByMember(slots: bigint[], byAddress: bigint[]): bigint[] {
  return slots.map((slot, i) => slot + (byAddress[i] ?? 0n))
}

export interface PotFunds {
  /** Pot-token cash, parked deposits included. */
  cash: bigint
  /** What the savings would bring back now. */
  savings: bigint
  /** Credits not yet pushed. */
  pending: bigint
  slots: bigint[]
}

const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n)

/**
 * Why the pot cannot cover `p`, or null. Slots and payouts are claims, not money, so a proposal is
 * signed only if what the pot holds still covers every claim after it runs.
 */
export function potShortfall(
  p: PotProposal,
  funds: PotFunds,
  fmt: (v: bigint) => string,
): string | null {
  const legs = sum(p.legs.map((leg) => leg.amount))
  switch (p.action) {
    case "pay": {
      if (funds.cash < legs) return `The pot holds ${fmt(funds.cash)} in cash.`
      const slotsAfter = sum(funds.slots.map((s, i) => s - (p.debits[i] ?? 0n)))
      if (funds.cash + funds.savings - legs < slotsAfter + funds.pending) {
        return "That would leave less in the pot than members have added."
      }
      return null
    }
    case "close": {
      if (funds.savings > 0n) return "Bring the savings back first."
      const payable = funds.cash - funds.pending
      const total = legs + sum(p.shares)
      if (total !== payable) return `Amounts must add up to ${fmt(payable)}.`
      return null
    }
    case "refund": {
      if (funds.savings > 0n) return "Bring the savings back first."
      const need = funds.pending + sum(funds.slots) + sum(p.shares)
      if (funds.cash < need) return `The pot needs ${fmt(need)} in cash to refund everyone.`
      return null
    }
    case "sweep":
      if (funds.cash - legs < funds.pending + sum(p.shares)) {
        return `The pot holds ${fmt(funds.cash - funds.pending)} to send back.`
      }
      return null
    case "savings-in":
      if (funds.cash - (p.savings?.amount ?? 0n) < funds.pending) return "Not enough cash to save."
      return null
    default:
      return null
  }
}

/** The proposal in words: "Pay @maya $600", "Pay out $1,240 and close". */
export function describePotProposal(
  p: PotProposal,
  who: (address: string) => string,
  fmt: (v: bigint) => string,
): string {
  switch (p.action) {
    case "pay":
      return p.legs.map((leg) => `Pay ${who(leg.to.toString())} ${fmt(leg.amount)}`).join(" and ")
    case "close":
      return `Pay out ${fmt(sum(p.shares) + sum(p.legs.map((l) => l.amount)))} and close`
    case "refund":
      return "Refund everyone"
    case "sweep":
      return `Send ${fmt(sum(p.shares) + sum(p.legs.map((l) => l.amount)))} of late money back`
    case "savings-in":
      return `Move ${fmt(p.savings?.amount ?? 0n)} into savings`
    case "savings-out":
      return "Bring savings back"
    case "savings-setting":
      return p.setting?.on ? "Turn savings on" : "Turn savings off"
    case "cancel":
      return "Cancel a proposal"
  }
}

/**
 * Whether savings are on: the pot's initial setting, overridden by the approved setting proposal
 * with the highest sequence. On a tie, off wins.
 */
export function livePotSavings(
  initial: boolean,
  groups: PotProposalGroup[],
  mode: SplitPayoutMode,
  threshold: number,
): boolean {
  let best: { seq: number; on: boolean } | undefined
  for (const g of groups) {
    const s = g.proposal.setting
    if (g.proposal.action !== "savings-setting" || !s) continue
    if (!isApproved(g.signers, mode, threshold)) continue
    if (!best || s.seq > best.seq || (s.seq === best.seq && !s.on)) best = { seq: s.seq, on: s.on }
  }
  return best ? best.on : initial
}

export function nextSavingsSeq(groups: PotProposalGroup[]): number {
  return groups.reduce((max, g) => Math.max(max, g.proposal.setting?.seq ?? -1), -1) + 1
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
