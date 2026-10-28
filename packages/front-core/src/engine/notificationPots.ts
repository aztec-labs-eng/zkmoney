/**
 * The bell's pot and group entries, read off the invite rows, the proposal signatures and the group
 * ledgers. Nothing the viewer did is ever reported back to them: an entry needs another member's
 * tag on it, and a signature this device made is marked `mine`. What a pot did on chain is a
 * reported fact instead (`potActivityEvents`), since only two reads of it tell what changed.
 */
import type { PotProposalWire } from "@obsidion/sdk"
import { parsePotInviteRequestId, parsePotLinkRequestId } from "../core/potInviteId"
import { potKindOf } from "../core/potKind"
import { normalizeGroupTag, type GroupPot } from "../core/services/groups/ledgerTypes"
import {
  memberSettlementEdges,
  settledEdgeKey,
  type MemberSettlementEdge,
} from "../core/services/groups/settlementPlan"
import type { GroupChatView, GroupLedgerView } from "../core/storages/GroupLedgerStore"
import type { PotSignatureRow } from "../core/storages/PotSignatureStore"
import type { PotStatusSnapshot } from "../core/storages/PotStatusStore"
import type { NotificationEvent } from "./notifications"
import type { PaymentRequest } from "./requests"

/**
 * How far back the records are read. Longer than the bell's 24h, because an invite sits unanswered
 * for days and a cost is recorded against a trip, not a moment.
 */
export const POT_ACTIVITY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

/** One created pot as this device knows it. */
export interface PotNotificationContext {
  /** Escrow address: the key the signature store is grouped by. */
  potAddress: string
  /** The link fragment that reopens it. */
  fragment: string
  name?: string
  /** Signatures a proposal needs; absent when unknown, and then nothing is called ready. */
  threshold?: number
  /** Only the creator's signature approves. */
  creatorOnly?: boolean
}

export interface PotGroupRecords {
  groupId: string
  name?: string
  view: GroupLedgerView
  chat: GroupChatView
  pots: readonly GroupPot[]
}

export interface PotSources {
  /** The viewer's tag, normalized; empty when unknown. */
  me: string
  requests: readonly PaymentRequest[]
  signatures: readonly { pot: PotNotificationContext; rows: readonly PotSignatureRow[] }[]
  groups: readonly PotGroupRecords[]
  loaded: boolean
}

export type PotTarget =
  | { type: "pot.invite"; requestId: string }
  /** A pot with no link yet is still a draft: its activity opens the list it sits in. */
  | { type: "pot.activity"; fragment?: string }
  | { type: "group.activity"; groupId: string }

/** One group as an entry names it. */
export interface PotGroupRef {
  groupId: string
  name?: string
}

/** What another member did in a group. Amounts in the group token's base units. */
export type GroupAbout =
  | { kind: "cost"; by: string; amount: bigint }
  | { kind: "costRemoved"; by: string; amount: bigint }
  /** The viewer's side of a settle-up round. */
  | { kind: "round"; edges: MemberSettlementEdge[] }
  | { kind: "payment"; from: string; amount: bigint }
  | { kind: "message"; by: string; text: string }
  | { kind: "nudge"; from: string; amount?: bigint }
  | { kind: "potStarted"; by: string; potName?: string }

export type PotAbout =
  /** An invite to the viewer waiting on an answer. */
  | { kind: "potInvite"; request: PaymentRequest }
  /** A pot the viewer was invited to was created. */
  | { kind: "potCreated"; request: PaymentRequest }
  /** A member answered the viewer's invite. */
  | { kind: "potMember"; request: PaymentRequest; joined: boolean }
  /**
   * A proposal: put up by another member (`proposed`), approved by another after the viewer
   * (`approved`), or given its approvals by another (`ready`). `by`: the member's tag.
   */
  | {
      kind: "potProposal"
      stage: "proposed" | "approved" | "ready"
      pot: PotNotificationContext
      proposal: PotProposalWire
      by?: string
    }
  | { kind: "group"; group: PotGroupRef; event: GroupAbout }

export interface PotEntry {
  id: string
  about: PotAbout
  timestampMs: number
  severity: "info" | "success"
  icon: string
  pending: false
  target: PotTarget
}

function fragmentOf(url: string): string | undefined {
  const at = url.indexOf("#")
  return at >= 0 && at < url.length - 1 ? url.slice(at + 1) : undefined
}

/** The pot or group an invite row's answer opens. */
function subjectTarget(row: PaymentRequest, draftId: string | null): PotTarget {
  if (potKindOf(row) === "group" && draftId) return { type: "group.activity", groupId: draftId }
  return { type: "pot.activity" }
}

function inviteEntries(requests: readonly PaymentRequest[], me: string, cutoff: number) {
  const out: PotEntry[] = []
  const entry = (
    id: string,
    about: PotAbout,
    request: PaymentRequest,
    icon: string,
    target: PotTarget,
  ) =>
    out.push({
      id,
      about,
      timestampMs: request.createdAt,
      severity: "info",
      icon,
      pending: false,
      target,
    })
  for (const row of requests) {
    if (row.createdAt < cutoff) continue
    if (me && normalizeGroupTag(row.contactTag) === me) continue
    const invite = row.invite === "split-pot"
    if (invite && row.direction === "incoming" && row.status === "pending") {
      entry(`pot:invite:${row.id}`, { kind: "potInvite", request: row }, row, "envelope", {
        type: "pot.invite",
        requestId: row.id,
      })
      continue
    }
    if (row.direction === "incoming" && row.link && potKindOf(row) === "pot") {
      const draftId = parsePotLinkRequestId(row.id)
      const fragment = fragmentOf(row.link)
      if (draftId && fragment) {
        entry(
          `pot:created:${draftId}`,
          { kind: "potCreated", request: row },
          row,
          "checkmark.circle",
          { type: "pot.activity", fragment },
        )
      }
      continue
    }
    if (invite && row.direction === "outgoing") {
      const draftId = parsePotInviteRequestId(row.id)?.draftId ?? null
      const target = subjectTarget(row, draftId)
      if (row.status === "accepted") {
        entry(
          `pot:joined:${row.id}`,
          { kind: "potMember", request: row, joined: true },
          row,
          "person.badge.plus",
          target,
        )
      } else if (row.status === "declined") {
        entry(
          `pot:declined:${row.id}`,
          { kind: "potMember", request: row, joined: false },
          row,
          "person.badge.minus",
          target,
        )
      }
    }
  }
  return out
}

/** The signature that gave the proposal its approvals, or undefined while it has too few. */
function completing(
  pot: PotNotificationContext,
  sorted: readonly PotSignatureRow[],
): PotSignatureRow | undefined {
  if (pot.creatorOnly) return sorted.find((r) => r.memberIndex === 0)
  if (!pot.threshold) return undefined
  const signers = new Set<number>()
  for (const row of sorted) {
    signers.add(row.memberIndex)
    if (signers.size >= pot.threshold) return row
  }
  return undefined
}

/**
 * A proposal waiting on the viewer is one entry however many members sign it: the earliest foreign
 * signer is credited.
 */
function signatureEntries(
  pot: PotNotificationContext,
  rows: readonly PotSignatureRow[],
  me: string,
  cutoff: number,
): PotEntry[] {
  const out: PotEntry[] = []
  const foreign = (row: PotSignatureRow) =>
    !row.mine && (me.length === 0 || normalizeGroupTag(row.senderTag ?? "") !== me)
  const target: PotTarget = { type: "pot.activity", fragment: pot.fragment }
  const address = pot.potAddress.toLowerCase()
  const byHash = new Map<string, PotSignatureRow[]>()
  for (const row of rows) {
    const hash = row.proposalHash.toLowerCase()
    byHash.set(hash, [...(byHash.get(hash) ?? []), row])
  }
  for (const [hash, signatures] of byHash) {
    const sorted = [...signatures].sort((a, b) => a.receivedAt - b.receivedAt)
    const proposal = sorted[0]!.proposal
    const id = `${address}:${hash}`
    const done = completing(pot, sorted)
    const mine = sorted.find((r) => r.mine)
    const push = (
      entryId: string,
      stage: "proposed" | "approved" | "ready",
      row: PotSignatureRow,
      by?: string,
    ) =>
      out.push({
        id: entryId,
        about: { kind: "potProposal", stage, pot, proposal, ...(by ? { by } : {}) },
        timestampMs: row.receivedAt,
        severity: stage === "ready" ? "success" : "info",
        icon: stage === "ready" ? "checkmark.circle" : "signature",
        pending: false,
        target,
      })
    const tagOf = (row: PotSignatureRow) => normalizeGroupTag(row.senderTag ?? "") || undefined

    if (done && !done.mine && done.receivedAt >= cutoff) push(`pot:ready:${id}`, "ready", done)
    if (mine) {
      // Approvals that came in after the viewer's own signature.
      for (const row of sorted.slice(1)) {
        if (!foreign(row) || row === done) continue
        if (row.receivedAt < cutoff || row.receivedAt <= mine.receivedAt) continue
        push(`pot:approved:${id}:${row.memberIndex}`, "approved", row, tagOf(row))
      }
      continue
    }
    // A proposal waiting on the viewer: not one they signed, nor one already approved.
    const first = sorted.find(foreign)
    if (!first || done || first.receivedAt < cutoff) continue
    push(`pot:proposal:${id}`, "proposed", first, tagOf(first))
  }
  return out
}

function groupEntries(records: PotGroupRecords, me: string, cutoff: number): PotEntry[] {
  if (me.length === 0) return []
  const { view, chat, groupId } = records
  const group: PotGroupRef = { groupId, ...(records.name ? { name: records.name } : {}) }
  const target: PotTarget = { type: "group.activity", groupId }
  const out: PotEntry[] = []
  const push = (
    id: string,
    at: number,
    event: GroupAbout,
    icon: string,
    severity: "info" | "success" = "info",
    to: PotTarget = target,
  ) =>
    out.push({
      id,
      about: { kind: "group", group, event },
      timestampMs: at,
      severity,
      icon,
      pending: false,
      target: to,
    })

  for (const e of view.expenses) {
    const by = normalizeGroupTag(e.recordedBy)
    if (by === me || e.recordedAt < cutoff) continue
    push(
      `group:expense:${groupId}:${e.id}`,
      e.recordedAt,
      { kind: "cost", by, amount: e.amount },
      "plus.circle",
    )
  }
  const voided = new Map(view.voided.map((e) => [e.id, e]))
  for (const entry of view.voids) {
    const by = normalizeGroupTag(entry.recordedBy)
    if (by === me) continue
    const expense = voided.get(entry.expenseId)
    if (!expense) continue
    const at = entry.voidedAt ?? expense.recordedAt
    if (at < cutoff) continue
    push(
      `group:void:${groupId}:${entry.expenseId}:${by}`,
      at,
      { kind: "costRemoved", by, amount: expense.amount },
      "minus.circle",
    )
  }
  for (const round of view.rounds) {
    if (normalizeGroupTag(round.proposedBy) === me || round.proposedAt < cutoff) continue
    // A settlement between two other members stays silent.
    const edges = memberSettlementEdges(round, me)
    if (!edges.length) continue
    push(
      `group:round:${groupId}:${round.round}`,
      round.proposedAt,
      { kind: "round", edges },
      "arrow.left.arrow.right",
    )
  }
  for (const edge of view.settled) {
    const from = normalizeGroupTag(edge.fromTag)
    const to = normalizeGroupTag(edge.toTag)
    if (to !== me || from === me || (edge.settledAt ?? 0) < cutoff) continue
    const key = settledEdgeKey({ round: edge.round ?? "", ...edge })
    push(
      `group:settled:${groupId}:${key}`,
      edge.settledAt ?? 0,
      { kind: "payment", from, amount: edge.amount },
      "checkmark.circle",
      "success",
    )
  }
  for (const m of chat.messages) {
    const by = normalizeGroupTag(m.sentBy)
    if (by === me || m.sentAt < cutoff) continue
    push(
      `group:message:${groupId}:${by}:${m.id}`,
      m.sentAt,
      { kind: "message", by, text: m.text },
      "envelope",
    )
  }
  for (const n of chat.nudges) {
    const from = normalizeGroupTag(n.fromTag)
    if (normalizeGroupTag(n.toTag) !== me || from === me || n.nudgedAt < cutoff) continue
    push(
      `group:nudge:${groupId}:${from}:${n.id}`,
      n.nudgedAt,
      { kind: "nudge", from, ...(n.amount !== undefined ? { amount: n.amount } : {}) },
      "arrow.left.arrow.right",
    )
  }
  for (const p of records.pots) {
    const by = normalizeGroupTag(p.by)
    if (by === me || p.startedAt < cutoff) continue
    push(
      `group:pot:${groupId}:${by}:${p.startedAt}`,
      p.startedAt,
      { kind: "potStarted", by, ...(p.name ? { potName: p.name } : {}) },
      "plus.circle",
      "info",
      { type: "pot.activity", fragment: p.potFragment },
    )
  }
  return out
}

/** Every pot and group entry the records make, within the window. */
export function potEntries(sources: PotSources | undefined, now: number): PotEntry[] {
  if (!sources) return []
  const me = normalizeGroupTag(sources.me)
  const cutoff = now - POT_ACTIVITY_WINDOW_MS
  return [
    ...inviteEntries(sources.requests, me, cutoff),
    ...sources.signatures.flatMap(({ pot, rows }) => signatureEntries(pot, rows, me, cutoff)),
    ...sources.groups.flatMap((records) => groupEntries(records, me, cutoff)),
  ]
}

/** What a pot did between two reads of the chain, as the bell reports it. Amounts in DAI units. */
export type PotActivity =
  /** `who`: the member as the viewer names them. */
  | { kind: "fund"; who: string; amount: bigint }
  /** A payment the pot made; `detail` is the payment in words, past tense, when known. */
  | { kind: "paid"; amount: bigint; detail?: string }
  /** The pot made a payment this device holds no proposal for. */
  | { kind: "paidUnknown" }
  | { kind: "settled"; refunded: boolean; amount: bigint; waiting: boolean }
  /** The refund date passed; `mine`: what comes back to the viewer. */
  | { kind: "expired"; mine: bigint }
  /** A pot's payout or refund landed in the viewer's balance. */
  | { kind: "paidYou"; refunded: boolean; amount: bigint }

export interface PotActivityData {
  pot: string
  /** Absent when the pot's link is not on this device. */
  fragment?: string
  name?: string
  activity: PotActivity
}

/** A proposal that ran between two reads, with the viewer's view of it. */
export interface PotRun {
  hash: string
  proposal: PotProposalWire
  /** Pays the viewer, whose bell names it as it lands instead. */
  paysMe: boolean
  /** The payment in words, past tense. */
  detail?: string
}

export interface PotActivityContext {
  /** The viewer's roster slot; negative when they are not on it. */
  me: number
  who(memberIndex: number): string
  /** A pot amount in DAI units: a pot that saves converts its shares. */
  value(atomic: bigint): bigint
  /** Decimals of the pot's token. */
  decimals: number
  /** Proposals that ran between the two reads, as this device knows them. */
  runs: readonly PotRun[]
  /** This device ran something on the pot since the previous read. */
  ranHere: boolean
}

const ENDING_ACTIONS = new Set(["close", "refund"])

const total = (values: readonly string[]) => values.reduce((a, v) => a + BigInt(v), 0n)

/** What a run moves: a payment's legs, a payout's shares, a refund's slots and extras. */
export function potProposalAmount(p: PotProposalWire): bigint {
  const out = BigInt(p.out?.amountAtomic ?? "0")
  if (p.action === "pay") return total(p.legs.map((l) => l.amountAtomic)) + out
  if (p.action === "refund") return BigInt(p.slotsTotal ?? "0") + total(p.shares)
  return total(p.shares) + out
}

const sumBy = (rows: { memberIndex: number; amount: string }[], memberIndex: number) =>
  rows.filter((r) => r.memberIndex === memberIndex).reduce((a, r) => a + BigInt(r.amount), 0n)

/** What member `i` has added: the computed share when both reads carry it, else the credited rows. */
const addedBy = (s: PotStatusSnapshot, i: number, computed: boolean) =>
  computed ? BigInt(s.added![i] ?? "0") : sumBy(s.contributions, i)

/**
 * The facts two reads of a pot tell: another member's add, a payment the pot made, the payout or
 * refund, the refund date passing. A first read has nothing to compare against: the pot is
 * announced by its invite. The viewer's own adds and runs are never news.
 */
export function potActivityEvents(
  potAddress: string,
  previous: PotStatusSnapshot | null,
  next: PotStatusSnapshot,
  ctx: PotActivityContext,
): NotificationEvent[] {
  if (!previous) return []
  const pot = potAddress.toLowerCase()
  const events: NotificationEvent[] = []
  const report = (id: string, activity: PotActivity) =>
    events.push({
      id,
      at: next.seenAt,
      kind: "potActivity",
      data: {
        pot,
        fragment: next.fragment,
        ...(next.name ? { name: next.name } : {}),
        activity,
      },
    })

  const computed = previous.added !== undefined && next.added !== undefined
  // Under a cent is a saving pot's re-valued add, not money someone added.
  const cent = 10n ** BigInt(Math.max(ctx.decimals - 2, 0))
  for (let i = 0; i < next.memberCount; i++) {
    if (i === ctx.me) continue
    const after = addedBy(next, i, computed)
    const added = after - addedBy(previous, i, computed)
    if (added < cent) continue
    report(`pot:fund:${pot}:${i}:${after}`, {
      kind: "fund",
      who: ctx.who(i),
      amount: ctx.value(added),
    })
  }

  const ended = !previous.settled && next.settled
  const acted = (next.approvedActions ?? 0) > (previous.approvedActions ?? Infinity)
  const mine = (ended || acted) && ctx.ranHere
  const runs = mine ? [] : ctx.runs

  if (acted && !mine) {
    const pays = runs.filter((r) => r.proposal.action === "pay")
    for (const pay of pays) {
      if (pay.paysMe) continue
      report(`pot:ran:${pot}:${pay.hash}`, {
        kind: "paid",
        amount: ctx.value(potProposalAmount(pay.proposal)),
        ...(pay.detail ? { detail: pay.detail } : {}),
      })
    }
    if (!pays.length && !runs.length && BigInt(next.potTotal) < BigInt(previous.potTotal)) {
      report(`pot:actions:${pot}:${next.approvedActions}`, { kind: "paidUnknown" })
    }
  }

  if (ended && !mine) {
    const ending = runs.find((r) => ENDING_ACTIONS.has(r.proposal.action))
    const amount = ending ? potProposalAmount(ending.proposal) : BigInt(previous.potTotal)
    report(`pot:settled:${pot}`, {
      kind: "settled",
      refunded: next.ended === "refunded",
      amount: ctx.value(amount),
      // A payout still in a slot moves only on a member's tap.
      waiting: next.pendingPayouts.length > 0,
    })
  }

  // Only a pot that refunds a missed goal has a refund date; 0 means none. Each read is judged at
  // its own time, since the date itself never changes.
  const expired = (s: PotStatusSnapshot) =>
    !s.settled &&
    BigInt(s.expiresAt) > 0n &&
    BigInt(Math.floor(s.seenAt / 1000)) > BigInt(s.expiresAt)
  if (!expired(previous) && expired(next)) {
    const share = ctx.me >= 0 ? next.added?.[ctx.me] ?? next.slots?.[ctx.me] : undefined
    const back = share !== undefined ? BigInt(share) : sumBy(next.contributions, ctx.me)
    report(`pot:expired:${pot}`, { kind: "expired", mine: ctx.value(back) })
  }
  return events
}
