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

import {
  GROUP_REACTION_SYMBOL_ORDER,
  type GroupExpense,
  type GroupExpenseVoid,
  type GroupMessage,
  type GroupNudge,
  type GroupPot,
  type GroupReaction,
  type GroupSettledEdge,
  type GroupSettlementRound,
  type GroupSplitKind,
  type Settlement,
} from "./ledgerTypes.js"

/** The wire kinds a group rides on. `group-settlement` carries a whole settle-up round. */
export const GROUP_LEDGER_WIRE_KINDS = [
  "group-expense",
  "group-expense-void",
  "group-settlement",
  "group-settled",
  "group-message",
  "group-reaction",
  "group-nudge",
  "group-pot",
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
  switch (field(content, "kind")) {
    case "group-settled":
    case "group-nudge":
      return text(content, "senderTag", "fromTag")
    case "group-message":
      return text(content, "senderTag", "sentBy")
    case "group-reaction":
      return text(content, "senderTag", "reactedBy")
    case "group-pot":
      return text(content, "senderTag", "by")
    default:
      return text(content, "senderTag", "recordedBy")
  }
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

export function parseGroupMessageWire(content: unknown): GroupMessage | null {
  const groupId = text(content, "groupId")
  const id = text(content, "messageId", "id")
  const body = text(content, "text")
  const sentBy = text(content, "sentBy")
  const sentAt = when(content, "sentAt")
  const signature = text(content, "signature")
  if (!groupId || !id || !body || !sentBy || sentAt === null || !signature) return null
  return { groupId, id, text: body, sentBy, sentAt, signature }
}

export function parseGroupReactionWire(content: unknown): GroupReaction | null {
  const groupId = text(content, "groupId")
  const targetId = text(content, "targetId")
  const symbol = GROUP_REACTION_SYMBOL_ORDER.find((s) => s === field(content, "symbol"))
  const rawAction = field(content, "action")
  const action = rawAction === "add" || rawAction === "remove" ? rawAction : null
  const reactedBy = text(content, "reactedBy")
  const reactedAt = when(content, "reactedAt")
  const signature = text(content, "signature")
  if (!groupId || !targetId || !symbol || !action || !reactedBy || reactedAt === null) return null
  if (!signature) return null
  return { groupId, targetId, symbol, action, reactedBy, reactedAt, signature }
}

export function parseGroupNudgeWire(content: unknown): GroupNudge | null {
  const groupId = text(content, "groupId")
  const id = text(content, "nudgeId", "id")
  const fromTag = text(content, "fromTag")
  const toTag = text(content, "toTag")
  const nudgedAt = when(content, "nudgedAt")
  const signature = text(content, "signature")
  if (!groupId || !id || !fromTag || !toTag || nudgedAt === null || !signature) return null
  const rawAmount = field(content, "amountAtomic")
  let amount: bigint | undefined
  if (rawAmount !== undefined) {
    const parsed = money(content, "amountAtomic")
    if (parsed === null || parsed <= 0n) return null
    amount = parsed
  }
  return {
    groupId,
    id,
    fromTag,
    toTag,
    ...(amount !== undefined ? { amount } : {}),
    nudgedAt,
    signature,
  }
}

export function parseGroupPotWire(content: unknown): GroupPot | null {
  const groupId = text(content, "groupId")
  const potFragment = text(content, "potFragment")
  const by = text(content, "by")
  const startedAt = when(content, "startedAt")
  const signature = text(content, "signature")
  if (!groupId || !potFragment || !by || startedAt === null || !signature) return null
  const name = text(content, "name")
  return { groupId, potFragment, ...(name ? { name } : {}), by, startedAt, signature }
}
