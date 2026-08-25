/**
 * Decoding ledger entries off the XMTP payment-request rail. Amounts ride as decimal strings and
 * come back as bigints.
 *
 * Strings are kept exactly as they arrived. The signature covers the bytes the recorder wrote, so
 * normalizing a tag or collapsing a description here would make every entry unverifiable; the
 * arithmetic normalizes tags on its own way in instead.
 *
 * Everything is peer-supplied, so nothing throws — an entry that will not decode returns `null` and
 * is dropped on its own.
 */

import type {
  GroupExpense,
  GroupExpenseVoid,
  GroupSettledEdge,
  GroupSettlementRound,
  GroupSplitKind,
  Settlement,
} from "./ledgerTypes.js"

/** The wire kinds a group ledger rides on. `group-settlement` carries a whole settle-up round. */
export const GROUP_LEDGER_WIRE_KINDS = [
  "group-expense",
  "group-expense-void",
  "group-settlement",
  "group-settled",
] as const

export type GroupLedgerWireKind = (typeof GROUP_LEDGER_WIRE_KINDS)[number]

/** True for any message this ledger owns, whatever else rides the same content type. */
export function isGroupLedgerKind(kind: unknown): kind is GroupLedgerWireKind {
  return GROUP_LEDGER_WIRE_KINDS.includes(kind as GroupLedgerWireKind)
}

const DECIMAL = /^[0-9]+$/
const SPLIT_KINDS: GroupSplitKind[] = ["equal", "shares", "exact"]

const field = (source: unknown, name: string): unknown =>
  (source as Record<string, unknown> | null | undefined)?.[name]

function text(source: unknown, ...names: string[]): string | null {
  for (const name of names) {
    const value = field(source, name)
    if (typeof value === "string" && value.length > 0) return value
  }
  return null
}

function money(source: unknown, ...names: string[]): bigint | null {
  for (const name of names) {
    const value = field(source, name)
    if (typeof value === "string" && DECIMAL.test(value)) return BigInt(value)
  }
  return null
}

/** `undefined` when the field is absent, `null` when it is present but unusable. */
function moneyList(source: unknown, ...names: string[]): bigint[] | null | undefined {
  for (const name of names) {
    const value = field(source, name)
    if (value === undefined) continue
    if (!Array.isArray(value)) return null
    const parsed = value.map((entry) =>
      typeof entry === "string" && DECIMAL.test(entry) ? BigInt(entry) : null,
    )
    return parsed.some((entry) => entry === null) ? null : (parsed as bigint[])
  }
  return undefined
}

function when(source: unknown, ...names: string[]): number | null {
  for (const name of names) {
    const value = field(source, name)
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value
  }
  return null
}

/** The tag whose signature and XMTP binding a message stands on. */
export function ledgerAuthorTag(content: unknown): string | null {
  const kind = field(content, "kind")
  if (kind === "group-settled") return text(content, "senderTag", "fromTag")
  return text(content, "senderTag", "recordedBy")
}

export function parseGroupExpenseWire(content: unknown): GroupExpense | null {
  const groupId = text(content, "groupId")
  const id = text(content, "expenseId", "id")
  const payerTag = text(content, "payerTag")
  const description = text(content, "description")
  const signature = text(content, "signature")
  const amount = money(content, "amountAtomic", "amount")
  const recordedAt = when(content, "recordedAt")
  const between = field(content, "between")
  const splitKind = SPLIT_KINDS.find((k) => k === field(content, "splitKind"))
  if (!groupId || !id || !payerTag || !signature || amount === null || recordedAt === null) {
    return null
  }
  if (!splitKind || !Array.isArray(between) || between.length === 0) return null
  if (between.some((entry) => typeof entry !== "string" || entry.length === 0)) return null

  const weights = moneyList(content, "weights", "weightsAtomic")
  if (weights === null) return null

  return {
    id,
    groupId,
    payerTag,
    description: description ?? "",
    amount,
    between: between as string[],
    splitKind,
    ...(weights ? { weights } : {}),
    recordedAt,
    recordedBy: text(content, "recordedBy") ?? payerTag,
    signature,
  }
}

export function parseGroupExpenseVoidWire(content: unknown): GroupExpenseVoid | null {
  const groupId = text(content, "groupId")
  const expenseId = text(content, "expenseId", "id")
  const recordedBy = text(content, "recordedBy", "voidedBy", "senderTag")
  const signature = text(content, "signature")
  if (!groupId || !expenseId || !recordedBy || !signature) return null
  return {
    groupId,
    expenseId,
    recordedBy,
    signature,
    ...(when(content, "voidedAt") !== null ? { voidedAt: when(content, "voidedAt")! } : {}),
  }
}

function parseEdge(entry: unknown): Settlement | null {
  const fromTag = text(entry, "fromTag")
  const toTag = text(entry, "toTag")
  const amount = money(entry, "amountAtomic", "amount")
  if (!fromTag || !toTag || amount === null || amount <= 0n) return null
  return { fromTag, toTag, amount }
}

export function parseGroupSettlementWire(content: unknown): GroupSettlementRound | null {
  const groupId = text(content, "groupId")
  const round = text(content, "round", "roundId")
  const proposedBy = text(content, "proposedBy", "senderTag")
  const signature = text(content, "signature")
  const proposedAt = when(content, "proposedAt")
  const rawEdges = field(content, "edges") ?? field(content, "settlements")
  if (!groupId || !round || !proposedBy || !signature || proposedAt === null) return null
  if (!Array.isArray(rawEdges) || rawEdges.length === 0) return null
  const edges = rawEdges.map(parseEdge)
  if (edges.some((edge) => edge === null)) return null
  return { groupId, round, edges: edges as Settlement[], proposedBy, proposedAt, signature }
}

export function parseGroupSettledWire(content: unknown): GroupSettledEdge | null {
  const edge = parseEdge(content)
  const groupId = text(content, "groupId")
  const txHash = text(content, "txHash", "settlementTxHash")
  if (!edge || !groupId || !txHash) return null
  const round = text(content, "round", "roundId")
  const signature = text(content, "signature")
  const settledAt = when(content, "settledAt")
  return {
    groupId,
    ...edge,
    txHash,
    ...(signature ? { signature } : {}),
    ...(round ? { round } : {}),
    ...(settledAt !== null ? { settledAt } : {}),
  }
}
