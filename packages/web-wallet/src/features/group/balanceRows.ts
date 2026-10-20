/**
 * How a group's balances and its settle-up plan read on screen. Pure: `groupNets` and
 * `buildSettlementPlan` do the arithmetic, this turns their output into rows.
 *
 * Nets sum to zero, so the panel always reads as a closed loop — somebody owed is somebody else
 * owing. A member at exactly zero is settled up, which is a state worth naming rather than showing
 * as "owed $0.00".
 */
import { expenseShares, money, normalizeGroupTag } from "@obsidion/front-core"
import type { GroupExpense, MemberNet, Settlement } from "@obsidion/front-core"

export { money }

export const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`

/** A typed note as the end of a sentence: "Dinner" reads "for dinner". Acronyms keep their case. */
export const inSentence = (text: string) =>
  /^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text

/** Owing is a warning, not an error: pink stays for things that went wrong. */
export type BalanceTone = "green" | "warn"

export interface BalanceRow {
  tag: string
  /** Contact name where there is one, else `@tag`. */
  label: string
  /** What this member's position says, e.g. `"is owed $40.00"`. */
  detail: string
  tone?: BalanceTone
  net: bigint
}

export interface SettlementRow {
  fromTag: string
  toTag: string
  /** `"Bob owes Sally $50.00"`, `"You owe Sally $50.00"`, `"Bob owes you $50.00"`. */
  text: string
  /** `"Bob to Sally · $50.00"`, the round card's line. */
  line: string
  amount: bigint
  /** The viewer's side of it, when they have one. */
  direction?: "owe" | "owed"
  paid: boolean
  txHash?: string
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
      tone: owed ? "green" : "warn",
      net: net.net,
    }
  })
}

export interface HeroPosition {
  /** `"You owe"`, `"You're owed"`, or `"Where you stand"` when there is no figure to give. */
  label: string
  /** A money figure, or the position said in words. */
  amount: string
  tone?: BalanceTone | "pink"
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
  if (!nets)
    return { label: "Where you stand", amount: "Not adding up", tone: "pink", figure: false }
  const mine = nets.find((n) => n.tag === myTag)
  if (!mine) return { label: "Where you stand", amount: "Not in this group", figure: false }
  if (mine.net === 0n)
    return { label: "Where you stand", amount: "Settled up", tone: "green", figure: false }
  return mine.net > 0n
    ? {
        label: "You're owed",
        amount: money(mine.net, decimals, { cents: true }),
        tone: "green",
        figure: true,
      }
    : {
        label: "You owe",
        amount: money(mine.net, decimals, { cents: true }),
        tone: "warn",
        figure: true,
      }
}

/**
 * The line under the hero: the group's biggest position that is not the viewer's own, then how
 * many costs it rests on. `"@sam is owed $139.50 · 3 costs"`.
 */
export function heroSub(
  nets: MemberNet[] | undefined,
  decimals: number,
  myTag: string,
  label: (tag: string) => string,
  costCount: number,
): string {
  if (costCount === 0) return "Nothing added yet"
  const costs = plural(costCount, "cost")
  const others = (nets ?? []).filter((n) => n.tag !== myTag && n.net !== 0n)
  if (others.length === 0) return costs
  const mine = nets?.find((n) => n.tag === myTag)?.net ?? 0n
  // Beside a viewer who is owed, the useful name is who owes most; otherwise who is owed most.
  const pick =
    mine > 0n
      ? others.reduce((a, b) => (b.net < a.net ? b : a))
      : others.reduce((a, b) => (b.net > a.net ? b : a))
  const verb = pick.net > 0n ? "is owed" : "owes"
  return `${label(pick.tag)} ${verb} ${money(pick.net, decimals)} · ${costs}`
}

/** The viewer's position as the Groups list says it, right-aligned on the row. */
export function myBalance(
  nets: MemberNet[],
  decimals: number,
  myTag: string,
): { text: string; tone: BalanceTone } | undefined {
  const mine = nets.find((n) => n.tag === myTag)
  if (!mine) return undefined
  if (mine.net === 0n) return { text: "Settled", tone: "green" }
  return mine.net > 0n
    ? { text: `You're owed ${money(mine.net, decimals)}`, tone: "green" }
    : { text: `You owe ${money(mine.net, decimals)}`, tone: "warn" }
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
    const verb = edge.fromTag === myTag ? "owe" : "owes"
    const amount = money(edge.amount, decimals)
    return {
      fromTag: edge.fromTag,
      toTag: edge.toTag,
      text: `${from} ${verb} ${to} ${amount}`,
      line: `${from} to ${to} · ${amount}`,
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

/** What the viewer owes `payerTag` for: the costs that payer covered and the viewer shares in. */
export function owedFor(
  expenses: GroupExpense[],
  payerTag: string,
  myTag: string,
  shape: (name: string) => string = (name) => name,
): string {
  const names = expenses
    .filter((e) => normalizeGroupTag(e.payerTag) === payerTag)
    .filter((e) => {
      try {
        return (expenseShares(e).get(myTag) ?? 0n) > 0n
      } catch {
        return false
      }
    })
    .map((e) => shape(e.description))
  if (names.length <= 2) return names.join(" and ")
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`
}

/** `"to @sam for dinner"`, one clause per member the viewer owes. */
export function oweLine(
  toPay: SettlementRow[],
  expenses: GroupExpense[],
  myTag: string,
  label: (tag: string) => string,
): string {
  return toPay
    .map((r) => {
      const what = owedFor(expenses, r.toTag, myTag, inSentence)
      return `to ${r.toTag === myTag ? "you" : label(r.toTag)}${what ? ` for ${what}` : ""}`
    })
    .join(" · ")
}

/** What a member has paid for the group, `"Paid $186"`, or `"Paid nothing"`. */
export function paidLine(expenses: GroupExpense[], tag: string, decimals: number): string {
  const total = expenses
    .filter((e) => normalizeGroupTag(e.payerTag) === tag)
    .reduce((sum, e) => sum + e.amount, 0n)
  return total > 0n ? `Paid ${money(total, decimals)}` : "Paid nothing"
}
