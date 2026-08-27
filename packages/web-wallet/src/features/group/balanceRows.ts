/**
 * How a group's balances and its settle-up plan read on screen. Pure: `groupNets` and
 * `buildSettlementPlan` do the arithmetic, this turns their output into rows.
 *
 * Nets sum to zero, so the panel always reads as a closed loop — somebody owed is somebody else
 * owing. A member at exactly zero is settled up, which is a state worth naming rather than showing
 * as "owed $0.00".
 */
import { formatUnits } from "viem"
import type { MemberNet, Settlement } from "@obsidion/front-core"

export interface BalanceRow {
  tag: string
  /** Contact name where there is one, else `@tag`. */
  label: string
  /** What this member's position says, e.g. `"is owed $40.00"`. */
  detail: string
  tone?: "green" | "pink"
  net: bigint
}

export interface SettlementRow {
  fromTag: string
  toTag: string
  /** `"Bob pays Sally $50.00"`, or `"You pay Sally $50.00"` for the viewer's own edge. */
  text: string
  amount: bigint
  /** The viewer's side of it, when they have one. */
  direction?: "owe" | "owed"
  paid: boolean
  txHash?: string
}

export function money(atomic: bigint, decimals: number): string {
  const value = atomic < 0n ? -atomic : atomic
  return `$${formatUnits(value, decimals)}`
}

/**
 * One row per roster member, in roster order. `myTag` is addressed in the second person, because a
 * panel that says "@alice owes $15" to alice reads as somebody else's problem.
 */
export function balanceRows(
  nets: MemberNet[],
  decimals: number,
  myTag: string,
  label: (tag: string) => string,
): BalanceRow[] {
  return nets.map((net) => {
    const mine = net.tag === myTag
    const who = mine ? "You" : label(net.tag)
    if (net.net === 0n) {
      return { tag: net.tag, label: who, detail: mine ? "settled up" : "is settled up", net: 0n }
    }
    const owed = net.net > 0n
    return {
      tag: net.tag,
      label: who,
      detail: owed
        ? `${mine ? "are owed" : "is owed"} ${money(net.net, decimals)}`
        : `${mine ? "owe" : "owes"} ${money(net.net, decimals)}`,
      tone: owed ? "green" : "pink",
      net: net.net,
    }
  })
}

export interface HeroPosition {
  /** `"You owe"`, `"You are owed"`, or `"Where you stand"` when there is no figure to give. */
  label: string
  /** A money figure, or the position said in words. */
  amount: string
  tone?: "green" | "pink"
  /** False when `amount` is words, which the hero sets in smaller type. */
  figure: boolean
}

/**
 * The group screen's hero: the viewer's own position, first. Nets that would not total are named
 * as such rather than shown as a figure derived from arithmetic the device has already rejected.
 */
export function heroPosition(
  nets: MemberNet[] | undefined,
  decimals: number,
  myTag: string,
): HeroPosition {
  if (!nets) return { label: "Where you stand", amount: "Not adding up", figure: false }
  const mine = nets.find((n) => n.tag === myTag)
  if (!mine) return { label: "Where you stand", amount: "Not in this group", figure: false }
  if (mine.net === 0n)
    return { label: "Where you stand", amount: "Settled up", tone: "green", figure: false }
  return mine.net > 0n
    ? { label: "You are owed", amount: money(mine.net, decimals), tone: "green", figure: true }
    : { label: "You owe", amount: money(mine.net, decimals), tone: "pink", figure: true }
}

/** The viewer's own line above the panel, and the row a group list shows. */
export function myBalanceLine(
  nets: MemberNet[],
  decimals: number,
  myTag: string,
): string | undefined {
  const mine = nets.find((n) => n.tag === myTag)
  if (!mine) return undefined
  if (mine.net === 0n) return "you are settled up"
  return mine.net > 0n
    ? `you are owed ${money(mine.net, decimals)}`
    : `you owe ${money(mine.net, decimals)}`
}

/** The netted transfers a plan calls for, said plainly. */
export function settlementRows(
  edges: (Settlement & { paid?: boolean; txHash?: string })[],
  decimals: number,
  myTag: string,
  label: (tag: string) => string,
): SettlementRow[] {
  return edges.map((edge) => {
    const from = edge.fromTag === myTag ? "You" : label(edge.fromTag)
    const to = edge.toTag === myTag ? "you" : label(edge.toTag)
    const verb = edge.fromTag === myTag ? "pay" : "pays"
    return {
      fromTag: edge.fromTag,
      toTag: edge.toTag,
      text: `${from} ${verb} ${to} ${money(edge.amount, decimals)}`,
      amount: edge.amount,
      ...(edge.fromTag === myTag
        ? { direction: "owe" as const }
        : edge.toTag === myTag
        ? { direction: "owed" as const }
        : {}),
      paid: edge.paid ?? false,
      ...(edge.txHash ? { txHash: edge.txHash } : {}),
    }
  })
}

/** One expense row's face: who paid, what for, the total, and the viewer's own share of it. */
export function expenseShareLine(
  share: bigint | undefined,
  decimals: number,
  paidByMe: boolean,
): string {
  if (share === undefined || share === 0n) return paidByMe ? "you paid" : "not your share"
  return `your share ${money(share, decimals)}`
}
