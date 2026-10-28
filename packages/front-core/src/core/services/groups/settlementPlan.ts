/**
 * Settling up. One member proposes a whole round — the full edge list, signed once — and every
 * other device recomputes the same plan from its own ledger and refuses anything that does not
 * match. Nobody mints a demand for money on anybody else's behalf, and a member cannot propose a
 * settlement in their own favour.
 *
 * The round id is derived from the ledger state being settled, not from a counter, so a round
 * proposed against a different set of expenses is a different round. That is what keeps a repeat
 * proposal idempotent while a later settlement is never deduped against an earlier one.
 *
 * Settling never deletes anything. Expenses stay; the edges that get paid land as `GroupSettledEdge`
 * rows and `groupNets` folds them in, so a settled group reads as all zeros and the next expense
 * starts a fresh balance.
 */

import { sha256ToField } from "@aztec-labs/foundation/crypto/sha256"
import { groupNets, settleUp } from "./expenseMath.js"
import {
  compareTags,
  normalizeGroupTag,
  type GroupExpense,
  type GroupSettledEdge,
  type GroupSettlementRound,
  type MemberNet,
  type Settlement,
} from "./ledgerTypes.js"

// Frozen domain for the round id. Changing it renames every round, which would let a settled round
// be proposed again.
const ROUND_ID_DOMAIN = "obsidion/group-settlement-round-id:1"

/** Hex characters of the round digest kept as the id. 64 bits — a group settles a handful of times. */
const ROUND_ID_HEX = 16

/** The ledger state a round is proposed against. */
export interface SettlementLedgerState {
  groupId: string
  /** Roster tags. Order is display-only; the round id sorts them. */
  roster: string[]
  /** Live expenses — voided ones already removed. */
  expenses: GroupExpense[]
  /** Edges already paid, across every earlier round. */
  settled?: GroupSettledEdge[]
}

/** The transfers that clear the board, plus the balances they come from. */
export interface GroupSettlementPlan {
  groupId: string
  round: string
  nets: MemberNet[]
  edges: Settlement[]
}

/**
 * The round id's encoding: `u32be(byteLength) || utf8` per part, the domain first, sha256 reduced
 * into a field. Mirrors how the sdk encodes the signed messages, and the length prefixes make it
 * injective, so no value can be shifted into its neighbour.
 *
 * Bytes are assembled as a plain `Uint8Array` and handed over through `toBuffer`, because a
 * `Buffer` built here is only recognized as one when this module and the hasher resolved the same
 * `buffer` implementation. They do not under every bundler, and an id that depended on which copy
 * won would name the same round differently on two devices.
 */
export function ledgerDigest(domain: string, parts: string[]): string {
  const encoder = new TextEncoder()
  const chunks = [domain, ...parts].map((part) => {
    const bytes = encoder.encode(part)
    const framed = new Uint8Array(4 + bytes.length)
    new DataView(framed.buffer).setUint32(0, bytes.length, false)
    framed.set(bytes, 4)
    return framed
  })
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const message = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    message.set(chunk, offset)
    offset += chunk.length
  }
  // `Bufferable` is typed as returning a Buffer; both Node's and the browser shim's `concat`
  // accept a Uint8Array, which is the point of handing one over.
  const bufferable = { toBuffer: () => message } as unknown as Parameters<
    typeof sha256ToField
  >[0][0]
  return sha256ToField([bufferable]).toString()
}

/** The join key for one paid edge: unique within a round, stable across devices. */
export function settledEdgeKey(edge: { round: string; fromTag: string; toTag: string }): string {
  return `${edge.round}:${normalizeGroupTag(edge.fromTag)}>${normalizeGroupTag(edge.toTag)}`
}

/**
 * The round's identity: a digest of exactly what is being settled — the group, its roster, the live
 * expense ids, and every edge already paid. Two devices holding the same ledger derive the same id;
 * a device that has since seen a new expense derives a different one, which is the honest answer,
 * because it would also compute different amounts.
 */
export function settlementRoundId(state: SettlementLedgerState): string {
  const roster = [...new Set(state.roster.map(normalizeGroupTag))]
    .filter((tag) => tag.length > 0)
    .sort(compareTags)
  const expenseIds = state.expenses.map((e) => e.id).sort(compareTags)
  const settledKeys = (state.settled ?? [])
    .map((edge) => settledEdgeKey({ round: edge.round ?? "", ...edge }))
    .sort(compareTags)

  const digest = ledgerDigest(ROUND_ID_DOMAIN, [
    state.groupId,
    String(roster.length),
    ...roster,
    String(expenseIds.length),
    ...expenseIds,
    String(settledKeys.length),
    ...settledKeys,
  ])
  return `0x${digest.slice(2, 2 + ROUND_ID_HEX)}`
}

/** The plan this ledger implies. `edges` is empty when everyone is already square. */
export function buildSettlementPlan(state: SettlementLedgerState): GroupSettlementPlan {
  const nets = groupNets(state.expenses, state.roster, state.settled ?? [])
  return {
    groupId: state.groupId,
    round: settlementRoundId(state),
    nets,
    edges: settleUp(nets),
  }
}

export type SettlementPlanVerdict = { ok: true } | { ok: false; reason: string }

function sameEdges(a: Settlement[], b: Settlement[]): boolean {
  if (a.length !== b.length) return false
  return a.every(
    (edge, i) =>
      normalizeGroupTag(edge.fromTag) === normalizeGroupTag(b[i].fromTag) &&
      normalizeGroupTag(edge.toTag) === normalizeGroupTag(b[i].toTag) &&
      edge.amount === b[i].amount,
  )
}

/**
 * Checks a received round against what this device's own ledger implies. A round whose id or edges
 * disagree is refused with a reason the UI can show — never silently accepted, and never silently
 * dropped, because a mismatch usually means the two devices have seen different expenses.
 */
export function verifySettlementPlan(
  round: Pick<GroupSettlementRound, "groupId" | "round" | "edges">,
  state: SettlementLedgerState,
): SettlementPlanVerdict {
  if (round.groupId !== state.groupId) return { ok: false, reason: "round is for another group" }
  let expected: GroupSettlementPlan
  try {
    expected = buildSettlementPlan(state)
  } catch (cause) {
    return { ok: false, reason: `ledger does not total: ${String(cause)}` }
  }
  if (round.round !== expected.round) {
    return { ok: false, reason: "round was proposed against a different ledger" }
  }
  if (!sameEdges(round.edges, expected.edges)) {
    return { ok: false, reason: "settlement edges do not match the ledger" }
  }
  return { ok: true }
}

/** One edge of a round as it stands: whether it has been paid, and by which transfer. */
export interface SettlementEdgeView extends Settlement {
  round: string
  paid: boolean
  txHash?: string
}

/** The same edge seen from one member's side. */
export interface MemberSettlementEdge extends SettlementEdgeView {
  /** `"owe"` when the viewer is the payer, `"owed"` when they are the payee. */
  direction: "owe" | "owed"
  counterpartyTag: string
}

/** The whole round with each edge's paid state folded in. */
export function settlementRoundView(
  round: Pick<GroupSettlementRound, "round" | "edges">,
  settled: GroupSettledEdge[] = [],
): { round: string; edges: SettlementEdgeView[]; complete: boolean } {
  const paid = new Map(
    settled.map((edge) => [settledEdgeKey({ round: edge.round ?? "", ...edge }), edge]),
  )
  const edges = round.edges.map((edge) => {
    const match = paid.get(settledEdgeKey({ round: round.round, ...edge }))
    return {
      round: round.round,
      fromTag: normalizeGroupTag(edge.fromTag),
      toTag: normalizeGroupTag(edge.toTag),
      amount: edge.amount,
      paid: match !== undefined,
      ...(match ? { txHash: match.txHash } : {}),
    }
  })
  return { round: round.round, edges, complete: edges.every((edge) => edge.paid) }
}

/**
 * The viewer's own side of a round, in plan order: what they must pay and what they are waiting on.
 * Derived entirely from the signed round, so every device shows the same rows.
 */
export function memberSettlementEdges(
  round: Pick<GroupSettlementRound, "round" | "edges">,
  myTag: string,
  settled: GroupSettledEdge[] = [],
): MemberSettlementEdge[] {
  const me = normalizeGroupTag(myTag)
  return settlementRoundView(round, settled)
    .edges.filter((edge) => edge.fromTag === me || edge.toTag === me)
    .map((edge) => ({
      ...edge,
      direction: edge.fromTag === me ? ("owe" as const) : ("owed" as const),
      counterpartyTag: edge.fromTag === me ? edge.toTag : edge.fromTag,
    }))
}

/**
 * The round a paid edge belongs to, when the announcement did not name one: the stored round that
 * actually calls for this transfer at this amount. `null` when no round does, which is the answer
 * that stops a member zeroing their own debt by announcing a transfer nobody agreed to.
 */
export function resolveSettledEdgeRound(
  edge: Pick<GroupSettledEdge, "fromTag" | "toTag" | "amount" | "round">,
  rounds: GroupSettlementRound[],
): string | null {
  const from = normalizeGroupTag(edge.fromTag)
  const to = normalizeGroupTag(edge.toTag)
  const calls = (round: GroupSettlementRound): boolean =>
    round.edges.some(
      (candidate) =>
        normalizeGroupTag(candidate.fromTag) === from &&
        normalizeGroupTag(candidate.toTag) === to &&
        candidate.amount === edge.amount,
    )
  if (edge.round) {
    const named = rounds.find((round) => round.round === edge.round)
    return named && calls(named) ? named.round : null
  }
  // Newest first: a repeat of the same edge belongs to the round that most recently called for it.
  const match = [...rounds].reverse().find(calls)
  return match ? match.round : null
}
