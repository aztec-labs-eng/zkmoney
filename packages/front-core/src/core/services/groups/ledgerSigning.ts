/**
 * Signing and verifying ledger and chat entries. The canonical byte encodings live in
 * `@obsidion/sdk` alongside the per-account key they are signed with; this module adapts them to the
 * stored shapes so a record signs and verifies exactly as it sits on disk.
 *
 * The signature covers the strings as written, so nothing here normalizes a tag or a text. Sanitize
 * a description or a message before signing it — never after.
 */

import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  canonicalGroupExpenseHash,
  canonicalGroupExpenseVoidHash,
  canonicalGroupSettlementHash,
  canonicalGroupSettlementRoundHash,
  canonicalGroupMessageHash,
  canonicalGroupNudgeHash,
  canonicalGroupReactionHash,
  signGroupExpense,
  signGroupExpenseVoid,
  signGroupMessage,
  signGroupNudge,
  signGroupPot,
  signGroupReaction,
  signGroupSettlement,
  signGroupSettlementRound,
  verifyGroupExpense,
  verifyGroupExpenseVoid,
  verifyGroupMessage,
  verifyGroupNudge,
  verifyGroupPot,
  verifyGroupReaction,
  verifyGroupSettlement,
  verifyGroupSettlementRound,
  type GroupExpenseSigningInput,
  type GroupExpenseVoidSigningInput,
  type GroupMessageSigningInput,
  type GroupNudgeSigningInput,
  type GroupPotSigningInput,
  type GroupReactionSigningInput,
  type GroupSettlementRoundSigningInput,
  type GroupSettlementSigningInput,
} from "@obsidion/sdk"
import type {
  GroupExpense,
  GroupExpenseVoid,
  GroupMessage,
  GroupNudge,
  GroupPot,
  GroupReaction,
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

const messageInput = (message: Unsigned<GroupMessage>): GroupMessageSigningInput => ({
  groupId: message.groupId,
  id: message.id,
  text: message.text,
  sentBy: message.sentBy,
  sentAt: message.sentAt,
})

const reactionInput = (reaction: Unsigned<GroupReaction>): GroupReactionSigningInput => ({
  groupId: reaction.groupId,
  targetId: reaction.targetId,
  symbol: reaction.symbol,
  action: reaction.action,
  reactedBy: reaction.reactedBy,
  reactedAt: reaction.reactedAt,
})

const nudgeInput = (nudge: Unsigned<GroupNudge>): GroupNudgeSigningInput => ({
  groupId: nudge.groupId,
  id: nudge.id,
  fromTag: nudge.fromTag,
  toTag: nudge.toTag,
  ...(nudge.amount !== undefined ? { amount: nudge.amount } : {}),
  nudgedAt: nudge.nudgedAt,
})

export function canonicalMessageHash(message: Unsigned<GroupMessage>): string {
  return canonicalGroupMessageHash(messageInput(message))
}

export function canonicalReactionHash(reaction: Unsigned<GroupReaction>): string {
  return canonicalGroupReactionHash(reactionInput(reaction))
}

export function canonicalNudgeHash(nudge: Unsigned<GroupNudge>): string {
  return canonicalGroupNudgeHash(nudgeInput(nudge))
}

export function signMessage(masterSecret: Fr, message: Unsigned<GroupMessage>): Promise<string> {
  return signGroupMessage({ masterSecret, message: messageInput(message) })
}

/** False for any malformed input; never throws. */
export function verifyMessageSignature(message: GroupMessage, pubkey: string): Promise<boolean> {
  return verifyGroupMessage({
    pubkey,
    message: messageInput(message),
    signature: message.signature,
  })
}

export function signReaction(masterSecret: Fr, reaction: Unsigned<GroupReaction>): Promise<string> {
  return signGroupReaction({ masterSecret, reaction: reactionInput(reaction) })
}

/** False for any malformed input; never throws. */
export function verifyReactionSignature(reaction: GroupReaction, pubkey: string): Promise<boolean> {
  return verifyGroupReaction({
    pubkey,
    reaction: reactionInput(reaction),
    signature: reaction.signature,
  })
}

export function signNudge(masterSecret: Fr, nudge: Unsigned<GroupNudge>): Promise<string> {
  return signGroupNudge({ masterSecret, nudge: nudgeInput(nudge) })
}

/** False for any malformed input; never throws. */
export function verifyNudgeSignature(nudge: GroupNudge, pubkey: string): Promise<boolean> {
  return verifyGroupNudge({ pubkey, nudge: nudgeInput(nudge), signature: nudge.signature })
}

const potInput = (pot: Unsigned<GroupPot>): GroupPotSigningInput => ({
  groupId: pot.groupId,
  potFragment: pot.potFragment,
  ...(pot.name ? { name: pot.name } : {}),
  by: pot.by,
  startedAt: pot.startedAt,
})

export function signGroupPotEntry(masterSecret: Fr, pot: Unsigned<GroupPot>): Promise<string> {
  return signGroupPot({ masterSecret, pot: potInput(pot) })
}

/** False for any malformed input; never throws. */
export function verifyGroupPotSignature(pot: GroupPot, pubkey: string): Promise<boolean> {
  return verifyGroupPot({ pubkey, pot: potInput(pot), signature: pot.signature })
}
