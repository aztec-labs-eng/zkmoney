/**
 * The arithmetic every device runs independently and must agree on to the penny: how one cost
 * divides, what each member is net owed, and the fewest transfers that clear the board.
 *
 * Two rules make independent devices agree. Tags are compared in their normalized form, and every
 * ordering that could otherwise be ambiguous falls back to tag order. Integer division never loses
 * an atom: the remainder is handed out one atom at a time, largest share first, ties by tag.
 */

import {
  compareTags,
  MAX_LEDGER_AMOUNT,
  normalizeGroupTag,
  type GroupExpense,
  type GroupSettledEdge,
  type MemberNet,
  type Settlement,
} from "./ledgerTypes.js"

/** Why an expense cannot be used, or `null` when it is sound. Never throws. */
export function expenseProblem(expense: GroupExpense): string | null {
  if (!expense || typeof expense !== "object") return "expense is not an object"
  if (typeof expense.id !== "string" || expense.id.length === 0) return "expense has no id"
  if (typeof expense.groupId !== "string" || expense.groupId.length === 0) {
    return "expense has no groupId"
  }
  if (typeof expense.amount !== "bigint" || expense.amount <= 0n) return "amount must be positive"
  if (expense.amount >= MAX_LEDGER_AMOUNT) return "amount is out of range"
  if (normalizeGroupTag(expense.payerTag).length === 0) return "expense has no payer"
  if (normalizeGroupTag(expense.recordedBy).length === 0) return "expense has no recorder"
  if (!Array.isArray(expense.between) || expense.between.length === 0) {
    return "expense is split between nobody"
  }

  const between = expense.between.map(normalizeGroupTag)
  if (between.some((tag) => tag.length === 0)) return "expense has an empty split member"
  if (new Set(between).size !== between.length) return "expense splits between a duplicate member"

  const { splitKind, weights } = expense
  if (splitKind === "equal") return weights === undefined ? null : "an equal split takes no weights"
  if (splitKind !== "shares" && splitKind !== "exact") return `unknown split kind ${splitKind}`
  if (!Array.isArray(weights) || weights.length !== between.length) {
    return "a weighted split needs one weight per member"
  }
  if (weights.some((w) => typeof w !== "bigint" || w < 0n || w >= MAX_LEDGER_AMOUNT)) {
    return "weights must be non-negative and in range"
  }
  if (splitKind === "shares") {
    return weights.reduce((sum, w) => sum + w, 0n) > 0n ? null : "shares must not all be zero"
  }
  return weights.reduce((sum, w) => sum + w, 0n) === expense.amount
    ? null
    : "exact parts must sum to the amount"
}

/**
 * Each member's share of one cost, keyed by normalized tag and iterating in tag order. The shares
 * always sum to exactly `expense.amount`.
 *
 * Integer division leaves a remainder of at most one atom per member. It goes to the largest shares
 * first, ties broken by tag order, so two devices land on identical maps without talking to each
 * other. `exact` splits carry no remainder — the parts are validated to sum to the total.
 *
 * Throws on an unsound expense; callers holding untrusted input check `expenseProblem` first.
 */
export function expenseShares(expense: GroupExpense): Map<string, bigint> {
  const problem = expenseProblem(expense)
  if (problem) throw new Error(`cannot split expense: ${problem}`)

  const members = expense.between
    .map((tag, i) => ({ tag: normalizeGroupTag(tag), weight: expense.weights?.[i] ?? 1n }))
    .sort((a, b) => compareTags(a.tag, b.tag))

  if (expense.splitKind === "exact") {
    return new Map(members.map((m) => [m.tag, m.weight]))
  }

  const totalWeight = members.reduce((sum, m) => sum + m.weight, 0n)
  const shares = members.map((m) => ({
    tag: m.tag,
    amount: (expense.amount * m.weight) / totalWeight,
  }))

  let remainder = expense.amount - shares.reduce((sum, s) => sum + s.amount, 0n)
  // A zero-weight member is not part of this cost, so no remainder atom may land on them.
  const order = shares
    .map((s, i) => ({ i, amount: s.amount, tag: s.tag, weight: members[i].weight }))
    .filter((s) => s.weight > 0n)
    .sort((a, b) =>
      a.amount === b.amount ? compareTags(a.tag, b.tag) : a.amount > b.amount ? -1 : 1,
    )
  for (const slot of order) {
    if (remainder === 0n) break
    shares[slot.i].amount += 1n
    remainder -= 1n
  }

  return new Map(shares.map((s) => [s.tag, s.amount]))
}

/**
 * Paid minus owed for every roster member, in roster order. Expenses build the paid/owed columns;
 * settled edges — rounds that were actually transferred — move the `settled` column, so a group
 * whose round has been paid reads as all zeros and new expenses start a fresh balance.
 *
 * The nets sum to zero by construction; a non-zero sum means the arithmetic is wrong, so it throws
 * rather than showing a plausible lie. An entry naming somebody outside the roster throws for the
 * same reason: silently dropping it would move the balance without saying so.
 */
export function groupNets(
  expenses: GroupExpense[],
  roster: string[],
  settled: GroupSettledEdge[] = [],
): MemberNet[] {
  const tags = roster.map(normalizeGroupTag).filter((tag) => tag.length > 0)
  const nets = new Map<string, MemberNet>()
  const order: string[] = []
  for (const tag of tags) {
    if (nets.has(tag)) continue
    nets.set(tag, { tag, paid: 0n, owed: 0n, settled: 0n, net: 0n })
    order.push(tag)
  }

  const slot = (tag: string, whose: string): MemberNet => {
    const member = nets.get(tag)
    if (!member) throw new Error(`${whose} names ${tag}, who is not in the roster`)
    return member
  }

  for (const expense of expenses) {
    const problem = expenseProblem(expense)
    if (problem) throw new Error(`cannot total expense ${expense?.id}: ${problem}`)
    slot(normalizeGroupTag(expense.payerTag), `expense ${expense.id}`).paid += expense.amount
    for (const [tag, share] of expenseShares(expense)) {
      slot(tag, `expense ${expense.id}`).owed += share
    }
  }

  for (const edge of settled) {
    if (typeof edge.amount !== "bigint" || edge.amount <= 0n) {
      throw new Error("a settled edge must move a positive amount")
    }
    slot(normalizeGroupTag(edge.fromTag), "a settled edge").settled += edge.amount
    slot(normalizeGroupTag(edge.toTag), "a settled edge").settled -= edge.amount
  }

  const result = order.map((tag) => {
    const member = nets.get(tag)!
    return { ...member, net: member.paid - member.owed + member.settled }
  })
  const sum = result.reduce((total, member) => total + member.net, 0n)
  if (sum !== 0n) throw new Error(`group nets must sum to zero, got ${sum}`)
  return result
}

/**
 * The fewest transfers that clear the board: the largest debtor pays the largest creditor as much
 * as the smaller of the two positions allows, repeatedly. Each step zeroes at least one position,
 * so a roster of n produces at most n-1 transfers. Ties in either position are broken by tag order,
 * which is what makes two devices emit the same list in the same order.
 *
 * Members at exactly zero take no part. Nobody ever pays themselves — a member is a debtor or a
 * creditor, never both.
 */
export function settleUp(nets: MemberNet[]): Settlement[] {
  const sum = nets.reduce((total, member) => total + member.net, 0n)
  if (sum !== 0n) throw new Error(`cannot settle nets that sum to ${sum}`)

  const debtors = nets
    .filter((m) => m.net < 0n)
    .map((m) => ({ tag: normalizeGroupTag(m.tag), amount: -m.net }))
  const creditors = nets
    .filter((m) => m.net > 0n)
    .map((m) => ({ tag: normalizeGroupTag(m.tag), amount: m.net }))

  const largest = (side: { tag: string; amount: bigint }[]): number => {
    let best = 0
    for (let i = 1; i < side.length; i++) {
      const better =
        side[i].amount === side[best].amount
          ? compareTags(side[i].tag, side[best].tag) < 0
          : side[i].amount > side[best].amount
      if (better) best = i
    }
    return best
  }

  const settlements: Settlement[] = []
  while (debtors.length > 0 && creditors.length > 0) {
    const d = largest(debtors)
    const c = largest(creditors)
    const amount = debtors[d].amount < creditors[c].amount ? debtors[d].amount : creditors[c].amount
    settlements.push({ fromTag: debtors[d].tag, toTag: creditors[c].tag, amount })
    debtors[d].amount -= amount
    creditors[c].amount -= amount
    if (debtors[d].amount === 0n) debtors.splice(d, 1)
    if (creditors[c].amount === 0n) creditors.splice(c, 1)
  }
  return settlements
}
