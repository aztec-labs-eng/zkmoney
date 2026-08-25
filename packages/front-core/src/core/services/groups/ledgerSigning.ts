/**
 * Signing and verifying ledger entries. The canonical byte encodings live in `@obsidion/sdk`'s
 * `potSigning` alongside the per-account key they are signed with; this module adapts them to the
 * stored `GroupExpense` / `GroupExpenseVoid` / `GroupSettledEdge` shapes so a record signs and
 * verifies exactly as it sits on disk.
 *
 * The signature covers the strings as written, so nothing here normalizes a tag or a description.
 * Sanitize a description before signing it — never after.
 */

import { Fr } from "@aztec/aztec.js/fields"
import {
  canonicalGroupExpenseHash,
  canonicalGroupExpenseVoidHash,
  canonicalGroupSettlementHash,
  canonicalGroupSettlementRoundHash,
  signGroupExpense,
  signGroupExpenseVoid,
  signGroupSettlement,
  signGroupSettlementRound,
  verifyGroupExpense,
  verifyGroupExpenseVoid,
  verifyGroupSettlement,
  verifyGroupSettlementRound,
  type GroupExpenseSigningInput,
  type GroupExpenseVoidSigningInput,
  type GroupSettlementRoundSigningInput,
  type GroupSettlementSigningInput,
} from "@obsidion/sdk"
import type {
  GroupExpense,
  GroupExpenseVoid,
  GroupSettledEdge,
  GroupSettlementRound,
} from "./ledgerTypes.js"

/** An entry as it is before it has been signed. */
export type Unsigned<T> = Omit<T, "signature">

const expenseInput = (expense: Unsigned<GroupExpense>): GroupExpenseSigningInput => ({
  groupId: expense.groupId,
  id: expense.id,
  payerTag: expense.payerTag,
  description: expense.description,
  amount: expense.amount,
  between: expense.between,
  splitKind: expense.splitKind,
  ...(expense.weights ? { weights: expense.weights } : {}),
  recordedAt: expense.recordedAt,
  recordedBy: expense.recordedBy,
})

const voidInput = (entry: Unsigned<GroupExpenseVoid>): GroupExpenseVoidSigningInput => ({
  groupId: entry.groupId,
  id: entry.expenseId,
  recordedBy: entry.recordedBy,
})

const settledInput = (edge: Unsigned<GroupSettledEdge>): GroupSettlementSigningInput => ({
  groupId: edge.groupId,
  fromTag: edge.fromTag,
  toTag: edge.toTag,
  amount: edge.amount,
  txHash: edge.txHash,
})

/** The message a recorder signs to enter one cost. `0x` + 64 hex. */
export function canonicalExpenseHash(expense: Unsigned<GroupExpense>): string {
  return canonicalGroupExpenseHash(expenseInput(expense))
}

/** The message a recorder signs to retract one of their own entries. */
export function canonicalVoidHash(entry: Unsigned<GroupExpenseVoid>): string {
  return canonicalGroupExpenseVoidHash(voidInput(entry))
}

/** The message the payer of one edge signs to announce it paid. */
export function canonicalSettledEdgeHash(edge: Unsigned<GroupSettledEdge>): string {
  return canonicalGroupSettlementHash(settledInput(edge))
}

const roundInput = (round: Unsigned<GroupSettlementRound>): GroupSettlementRoundSigningInput => ({
  groupId: round.groupId,
  round: round.round,
  edges: round.edges,
  proposedBy: round.proposedBy,
  proposedAt: round.proposedAt,
})

/** The message a proposer signs over a whole settle-up round. */
export function canonicalSettlementRoundHash(round: Unsigned<GroupSettlementRound>): string {
  return canonicalGroupSettlementRoundHash(roundInput(round))
}

export async function signExpense(
  masterSecret: Fr,
  expense: Unsigned<GroupExpense>,
): Promise<string> {
  return (await signGroupExpense({ masterSecret, expense: expenseInput(expense) })).signature
}

/** False for any malformed input; never throws. */
export async function verifyExpenseSignature(
  expense: GroupExpense,
  pubkey: string,
): Promise<boolean> {
  return verifyGroupExpense({
    pubkey,
    expense: expenseInput(expense),
    signature: expense.signature,
  })
}

export async function signVoid(
  masterSecret: Fr,
  entry: Unsigned<GroupExpenseVoid>,
): Promise<string> {
  return (await signGroupExpenseVoid({ masterSecret, void: voidInput(entry) })).signature
}

/** False for any malformed input; never throws. */
export async function verifyVoidSignature(
  entry: GroupExpenseVoid,
  pubkey: string,
): Promise<boolean> {
  return verifyGroupExpenseVoid({ pubkey, void: voidInput(entry), signature: entry.signature })
}

export async function signSettledEdge(
  masterSecret: Fr,
  edge: Unsigned<GroupSettledEdge>,
): Promise<string> {
  return (await signGroupSettlement({ masterSecret, settlement: settledInput(edge) })).signature
}

/** False for any malformed input, including an unsigned edge; never throws. */
export async function verifySettledEdgeSignature(
  edge: GroupSettledEdge,
  pubkey: string,
): Promise<boolean> {
  if (!edge.signature) return false
  return verifyGroupSettlement({
    pubkey,
    settlement: settledInput(edge),
    signature: edge.signature,
  })
}

export async function signSettlementRound(
  masterSecret: Fr,
  round: Unsigned<GroupSettlementRound>,
): Promise<string> {
  return (await signGroupSettlementRound({ masterSecret, round: roundInput(round) })).signature
}

/** False for any malformed input; never throws. */
export async function verifySettlementRoundSignature(
  round: GroupSettlementRound,
  pubkey: string,
): Promise<boolean> {
  return verifyGroupSettlementRound({
    pubkey,
    round: roundInput(round),
    signature: round.signature,
  })
}
