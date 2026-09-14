/**
 * Verified ingestion of the group-ledger messages, built like `PotSignatureIngest`. A row is stored
 * only when this device knows the group's roster, an address on the DM peer's inbox owns the tag the message stands on,
 * that tag belongs to a roster member, and the Schnorr signature over the canonical message checks
 * out against the pubkey the roster commits to.
 *
 * A message failing any of those is dropped on its own. The ledger is append-only and every row
 * carries its own signature, so one bad message can never poison or discard the rest of it.
 *
 * Two entries get an extra gate beyond their signature, because a signature only proves who said
 * something, not that it is true:
 *  - a settle-up round is recomputed from this device's own ledger and refused if the edges
 *    disagree, so a member cannot propose a settlement in their own favour;
 *  - a paid edge must be one a stored round actually calls for, at the amount it calls for, so
 *    nobody clears their own debt by announcing a transfer nobody agreed to.
 */

import {
  verifyExpenseSignature,
  verifySettledEdgeSignature,
  verifySettlementRoundSignature,
  verifyVoidSignature,
} from "../core/services/groups/ledgerSigning.js"
import { expenseProblem } from "../core/services/groups/expenseMath.js"
import {
  isGroupLedgerKind,
  ledgerAuthorTag,
  parseGroupExpenseVoidWire,
  parseGroupExpenseWire,
  parseGroupSettledWire,
  parseGroupSettlementWire,
  type GroupLedgerWireKind,
} from "../core/services/groups/ledgerWire.js"
import {
  normalizeGroupTag,
  type GroupExpense,
  type GroupExpenseVoid,
  type GroupSettledEdge,
  type GroupSettlementRound,
} from "../core/services/groups/ledgerTypes.js"
import {
  resolveSettledEdgeRound,
  verifySettlementPlan,
} from "../core/services/groups/settlementPlan.js"
import type { GroupLedgerStore } from "../core/storages/GroupLedgerStore.js"
import type { PotSenderBindingResolver } from "./PotSignatureIngest.js"
import type { RequestReceiverLogger } from "./RequestReceiver.js"
import { hasAddress } from "./tagForwardResolver.js"
import type { RequestIgnoreReason, RequestReceiveStatus } from "./requestReceiverTypes.js"

export { isGroupLedgerKind }
export type { GroupLedgerWireKind }

/** A group's membership as this device knows it: tags in slot order with their committed keys. */
export interface GroupLedgerRoster {
  memberTags: string[]
  /** Pot-signing pubkeys, aligned with `memberTags`. */
  signerPubkeys: string[]
  /** L2 addresses, aligned with `memberTags`. Checked against the sender's registry identity when
   * present; a slot left undefined skips that check. */
  memberAddresses?: (string | undefined)[]
}

export interface GroupRosterResolver {
  /** `null` when this device knows no such group. */
  resolveGroupRoster(groupId: string): Promise<GroupLedgerRoster | null>
}

/** Signature checks, injected so tests can drive the pipeline without real keys. */
export interface GroupEntryVerifier {
  verifyExpense(expense: GroupExpense, pubkey: string): Promise<boolean>
  verifyVoid(entry: GroupExpenseVoid, pubkey: string): Promise<boolean>
  verifyRound(round: GroupSettlementRound, pubkey: string): Promise<boolean>
  verifySettledEdge(edge: GroupSettledEdge, pubkey: string): Promise<boolean>
}

/** Schnorr over the canonical messages — what production uses. */
export const schnorrGroupEntryVerifier: GroupEntryVerifier = {
  verifyExpense: verifyExpenseSignature,
  verifyVoid: verifyVoidSignature,
  verifyRound: verifySettlementRoundSignature,
  verifySettledEdge: verifySettledEdgeSignature,
}

export type GroupLedgerWrites = Pick<
  GroupLedgerStore,
  "addExpense" | "addVoid" | "addRound" | "addSettledEdge" | "list"
>

const noopLogger: RequestReceiverLogger = { warn: () => undefined }

const ignored = (reason: RequestIgnoreReason): RequestReceiveStatus => ({
  status: "ignored",
  reason,
})

export class GroupLedgerIngest {
  constructor(
    private readonly store: GroupLedgerWrites,
    private readonly roster: GroupRosterResolver,
    private readonly binding: PotSenderBindingResolver,
    private readonly logger: RequestReceiverLogger = noopLogger,
    private readonly verifier: GroupEntryVerifier = schnorrGroupEntryVerifier,
  ) {}

  async ingest(
    content: unknown,
    senderXmtpAddresses: readonly string[] | undefined,
  ): Promise<RequestReceiveStatus> {
    const kind = (content as { kind?: unknown } | null)?.kind
    if (!isGroupLedgerKind(kind)) return ignored("invalid-group-entry")
    const groupId = (content as { groupId?: unknown }).groupId
    if (typeof groupId !== "string" || groupId.length === 0) return ignored("invalid-group-entry")

    let roster: GroupLedgerRoster | null
    try {
      roster = await this.roster.resolveGroupRoster(groupId)
    } catch (cause) {
      this.logger.warn("[GroupLedgerIngest] roster resolver threw", { cause: String(cause) })
      return { status: "deferred", reason: "group-roster-unavailable" }
    }
    if (!roster) return ignored("unknown-group")

    const gate = await this.senderGate(roster, content, senderXmtpAddresses)
    if (gate) return gate

    switch (kind) {
      case "group-expense":
        return this.ingestExpense(groupId, roster, content)
      case "group-expense-void":
        return this.ingestVoid(groupId, roster, content)
      case "group-settlement":
        return this.ingestRound(groupId, roster, content)
      case "group-settled":
        return this.ingestSettledEdge(groupId, roster, content)
    }
  }

  /** The committed signing key for a roster member, or `null` when they are not one. */
  private pubkeyFor(roster: GroupLedgerRoster, memberTag: string): string | null {
    const slot = roster.memberTags.findIndex(
      (t) => normalizeGroupTag(t) === normalizeGroupTag(memberTag),
    )
    if (slot < 0) return null
    const pubkey = roster.signerPubkeys[slot]
    return typeof pubkey === "string" && pubkey.length > 0 ? pubkey : null
  }

  /** The tag the message stands on must bind to the DM peer's inbox and sit in the roster. */
  private async senderGate(
    roster: GroupLedgerRoster,
    content: unknown,
    senderXmtpAddresses: readonly string[] | undefined,
  ): Promise<RequestReceiveStatus | null> {
    const senderTag = normalizeGroupTag(ledgerAuthorTag(content))
    if (senderTag.length === 0) return ignored("invalid-group-entry")

    const slot = roster.memberTags.findIndex((t) => normalizeGroupTag(t) === senderTag)
    if (slot < 0) return ignored("not-a-group-member")

    let identity
    try {
      identity = await this.binding.resolveTagIdentity(senderTag)
    } catch (cause) {
      this.logger.warn("[GroupLedgerIngest] binding resolver threw", { cause: String(cause) })
      return { status: "deferred", reason: "binding-resolver-unavailable" }
    }
    const memberAddress = roster.memberAddresses?.[slot]
    const addressMismatch =
      !!memberAddress &&
      (!identity?.l2Address || identity.l2Address.toLowerCase() !== memberAddress.toLowerCase())
    if (
      !identity?.xmtpAddress ||
      !hasAddress(senderXmtpAddresses ?? [], identity.xmtpAddress) ||
      addressMismatch
    ) {
      this.logger.warn("[GroupLedgerIngest] sender binding mismatch, message dropped", {
        tag: senderTag,
      })
      return { status: "ignored", reason: "sender-binding-mismatch" }
    }
    return null
  }

  private async ingestExpense(
    groupId: string,
    roster: GroupLedgerRoster,
    content: unknown,
  ): Promise<RequestReceiveStatus> {
    const expense = parseGroupExpenseWire(content)
    if (!expense || expense.groupId !== groupId) return ignored("invalid-group-entry")
    if (expenseProblem(expense)) return ignored("invalid-group-entry")

    const members = new Set(roster.memberTags.map(normalizeGroupTag))
    const inRoster = (tag: string): boolean => members.has(normalizeGroupTag(tag))
    if (!inRoster(expense.payerTag) || !expense.between.every(inRoster)) {
      return ignored("not-a-group-member")
    }
    const pubkey = this.pubkeyFor(roster, expense.recordedBy)
    if (!pubkey) return ignored("not-a-group-member")
    if (!(await this.verifier.verifyExpense(expense, pubkey))) {
      return ignored("invalid-group-entry")
    }

    const { inserted } = await this.store.addExpense(groupId, expense)
    return inserted ? { status: "accepted", kind: "group-expense" } : { status: "duplicate" }
  }

  private async ingestVoid(
    groupId: string,
    roster: GroupLedgerRoster,
    content: unknown,
  ): Promise<RequestReceiveStatus> {
    const entry = parseGroupExpenseVoidWire(content)
    if (!entry || entry.groupId !== groupId) return ignored("invalid-group-entry")

    const pubkey = this.pubkeyFor(roster, entry.recordedBy)
    if (!pubkey) return ignored("not-a-group-member")
    if (!(await this.verifier.verifyVoid(entry, pubkey))) return ignored("invalid-group-entry")

    // A void naming an entry this device has never seen is kept and stays inert until it arrives.
    const { inserted } = await this.store.addVoid(groupId, entry)
    return inserted ? { status: "accepted", kind: "group-expense-void" } : { status: "duplicate" }
  }

  private async ingestRound(
    groupId: string,
    roster: GroupLedgerRoster,
    content: unknown,
  ): Promise<RequestReceiveStatus> {
    const round = parseGroupSettlementWire(content)
    if (!round || round.groupId !== groupId) return ignored("invalid-group-entry")

    const pubkey = this.pubkeyFor(roster, round.proposedBy)
    if (!pubkey) return ignored("not-a-group-member")
    if (!(await this.verifier.verifyRound(round, pubkey))) return ignored("invalid-group-entry")

    const ledger = await this.store.list(groupId)
    // Checked against the ledger as it stood when the round went out. Its own paid edges are left
    // out, so a re-delivery after one of its transfers cleared is still the same round, not a
    // tampered one.
    const verdict = verifySettlementPlan(round, {
      groupId,
      roster: roster.memberTags,
      expenses: ledger.expenses,
      settled: ledger.settled.filter((edge) => edge.round !== round.round),
    })
    if (!verdict.ok) {
      this.logger.warn("[GroupLedgerIngest] settlement round refused", {
        groupId,
        round: round.round,
        reason: verdict.reason,
      })
      return ignored("settlement-plan-mismatch")
    }

    // A repeat of a round already held is a no-op, never a second demand for money.
    const { inserted } = await this.store.addRound(groupId, round)
    return inserted ? { status: "accepted", kind: "group-settlement" } : { status: "duplicate" }
  }

  private async ingestSettledEdge(
    groupId: string,
    roster: GroupLedgerRoster,
    content: unknown,
  ): Promise<RequestReceiveStatus> {
    const edge = parseGroupSettledWire(content)
    if (!edge || edge.groupId !== groupId) return ignored("invalid-group-entry")

    // Only the payer announces their own transfer. Without a signature the binding gate is the only
    // evidence, and it only speaks for the sender — so the sender must be the payer.
    const pubkey = this.pubkeyFor(roster, edge.fromTag)
    if (!pubkey) return ignored("not-a-group-member")
    if (edge.signature) {
      if (!(await this.verifier.verifySettledEdge(edge, pubkey))) {
        return ignored("invalid-group-entry")
      }
    } else if (normalizeGroupTag(ledgerAuthorTag(content)) !== normalizeGroupTag(edge.fromTag)) {
      return ignored("invalid-group-entry")
    }

    const ledger = await this.store.list(groupId)
    const round = resolveSettledEdgeRound(edge, ledger.rounds)
    if (!round) return ignored("settlement-plan-mismatch")

    const { inserted } = await this.store.addSettledEdge(groupId, {
      ...edge,
      round,
      settledAt: edge.settledAt ?? Date.now(),
    })
    return inserted ? { status: "accepted", kind: "group-settled" } : { status: "duplicate" }
  }
}
