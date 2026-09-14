/**
 * The add-expense form's rules: typed text becomes the unsigned `GroupExpense` the ledger signs,
 * or a refusal the form shows. Pure, so vitest covers the arithmetic without the asset layer.
 *
 * Amounts are parsed to atomic base units and never float. `expenseProblem` from front-core has
 * the last word — this module only turns text into the shape it judges, so the form and every
 * receiving device apply one rule, not two that drift.
 */
import {
  expenseProblem,
  parseEscrowAmount,
  sanitizeExpenseDescription,
  type GroupExpense,
  type GroupSplitKind,
} from "@obsidion/front-core"
import { normalizeTag } from "./groupStore"

/** An entry as it is before it has been signed. */
export type UnsignedExpense = Omit<GroupExpense, "signature">

export interface ExpenseFormInput {
  groupId: string
  /** Who actually paid in the real world. */
  payerTag: string
  description: string
  /** Display amount as typed, e.g. `"12.50"`. */
  amount: string
  /** Roster tags this cost is split across, in roster order. */
  between: string[]
  splitKind: GroupSplitKind
  /** `shares`: whole-number weights per `between` entry. `exact`: display amounts. Ignored for
   * `equal`. */
  weights?: Record<string, string>
  /** Who is entering it — the signer. */
  recordedBy: string
  decimals: number
}

export type ComposedExpense =
  | { expense: UnsignedExpense; problem?: undefined }
  | { expense?: undefined; problem: string }

const WHOLE_NUMBER = /^[0-9]+$/

function parseWeights(input: ExpenseFormInput, between: string[]): bigint[] | string {
  const typed = input.weights ?? {}
  const parsed: bigint[] = []
  for (const tag of between) {
    const text = (typed[tag] ?? "").trim()
    if (text === "")
      return input.splitKind === "shares" ? "Give everyone a share." : "Enter every amount."
    if (input.splitKind === "shares") {
      if (!WHOLE_NUMBER.test(text)) return "Shares are whole numbers."
      if (BigInt(text) === 0n) return "Shares are at least 1. Leave out anyone who owes nothing."
      parsed.push(BigInt(text))
      continue
    }
    let part: bigint
    try {
      part = parseEscrowAmount(text, input.decimals).atomic
    } catch {
      return "Enter valid amounts."
    }
    // The wire refuses a zero weight: a member who owes nothing is left out of the split instead.
    if (part === 0n) return "Every part is more than zero. Leave out anyone who owes nothing."
    parsed.push(part)
  }
  return parsed
}

/**
 * The unsigned entry this form describes, or the reason it cannot be entered. `id` and `recordedAt`
 * are passed in rather than minted here so a re-render never re-mints them mid-typing.
 */
export function composeExpense(
  input: ExpenseFormInput,
  identity: { id: string; recordedAt: number },
): ComposedExpense {
  const between = [...new Set(input.between.map(normalizeTag).filter((t) => t.length > 0))]
  if (between.length === 0) return { problem: "Pick who this is split between." }

  const description = sanitizeExpenseDescription(input.description)
  if (description === "") return { problem: "Say what it was for." }

  let amount: bigint
  try {
    amount = parseEscrowAmount(input.amount.trim(), input.decimals).atomic
  } catch {
    return { problem: "Enter a valid amount." }
  }
  if (amount < 0n) return { problem: "Enter a valid amount." }
  if (amount === 0n) return { problem: "Enter an amount." }

  let weights: bigint[] | undefined
  if (input.splitKind !== "equal") {
    const parsed = parseWeights(input, between)
    if (typeof parsed === "string") return { problem: parsed }
    weights = parsed
  }

  const expense: UnsignedExpense = {
    id: identity.id,
    groupId: input.groupId,
    payerTag: normalizeTag(input.payerTag),
    description,
    amount,
    between,
    splitKind: input.splitKind,
    ...(weights ? { weights } : {}),
    recordedAt: identity.recordedAt,
    recordedBy: normalizeTag(input.recordedBy),
  }

  // The same judgement every receiving device makes. A signature-shaped placeholder keeps the
  // shape whole; `expenseProblem` never reads it.
  const problem = expenseProblem({ ...expense, signature: "0x" } as GroupExpense)
  if (problem) return { problem: formProblem(problem, input.splitKind) }
  return { expense }
}

/** Front-core's reason, said the way the form says things. */
function formProblem(reason: string, splitKind: GroupSplitKind): string {
  if (reason === "exact parts must sum to the amount")
    return "The parts have to add up to the total."
  if (reason === "shares must not all be zero") return "Give at least one person a share."
  if (reason === "expense splits between a duplicate member") return "Somebody is listed twice."
  if (reason === "amount is out of range") return "That amount is too large."
  if (splitKind === "exact") return "Enter valid amounts."
  return "Check the split."
}

/** What the exact-amounts editor still has to assign, negative once it has assigned too much. */
export function exactRemainder(
  amount: string,
  weights: Record<string, string>,
  between: string[],
  decimals: number,
): bigint | undefined {
  const atomic = (text: string): bigint | undefined => {
    try {
      return parseEscrowAmount(text.trim(), decimals).atomic
    } catch {
      return undefined
    }
  }
  const total = atomic(amount)
  if (total === undefined) return undefined
  let assigned = 0n
  for (const tag of between) {
    const part = atomic(weights[tag] ?? "0")
    if (part === undefined) return undefined
    assigned += part
  }
  return total - assigned
}
