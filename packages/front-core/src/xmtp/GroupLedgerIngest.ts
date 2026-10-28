/**
 * Verified ingestion of the group ledger and chat messages, built like `PotSignatureIngest`. A row is stored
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
 *    nobody clears their own debt by announcing a transfer nobody agreed to. An edge no round calls
 *    for counts only when an approved pot payout settled it (see `verifyPotPayoutEdge`).
 *
 * An entry this wallet sent from another of its devices (`own`, see `ownClaim`) skips the registry
 * binding and those two gates, which guard against other members, but still needs its signature.
 */

import {
  verifyExpenseSignature,
  verifyGroupPotSignature,
  verifyMessageSignature,
  verifyNudgeSignature,
  verifyReactionSignature,
  verifySettledEdgeSignature,
  verifySettlementRoundSignature,
  verifyVoidSignature,
} from "../core/services/groups/ledgerSigning.js"
import { expenseProblem } from "../core/services/groups/expenseMath.js"
import {
  groupPotProblem,
  verifyPotPayoutEdge,
  type PotPayoutEvidence,
} from "../core/services/groups/groupPot.js"
import {
  isGroupLedgerKind,
  ledgerAuthorTag,
  parseGroupExpenseVoidWire,
  parseGroupExpenseWire,
  parseGroupMessageWire,
  parseGroupNudgeWire,
  parseGroupPotWire,
  parseGroupReactionWire,
  parseGroupSettledWire,
  parseGroupSettlementWire,
  type GroupLedgerWireKind,
} from "../core/services/groups/ledgerWire.js"
import {
  GROUP_MESSAGE_MAX_BYTES,
  normalizeGroupTag,
  type GroupExpense,
  type GroupExpenseVoid,
  type GroupMessage,
  type GroupNudge,
  type GroupPot,
  type GroupReaction,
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
import { hasAddress, ownClaim } from "./tagForwardResolver.js"
import type {
  OwnAuthor,
  RequestIgnoreReason,
  RequestReceiveStatus,
} from "./requestReceiverTypes.js"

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

/** The approved pot payouts of a group that settle `round`, as this device holds them. */
export interface GroupPotPayoutResolver {
  resolvePotPayouts(groupId: string, round: string): Promise<PotPayoutEvidence[]>
}

/** Signature checks, injected so tests can drive the pipeline without real keys. */
export interface GroupEntryVerifier {
  verifyExpense(expense: GroupExpense, pubkey: string): Promise<boolean>
  verifyVoid(entry: GroupExpenseVoid, pubkey: string): Promise<boolean>
  verifyRound(round: GroupSettlementRound, pubkey: string): Promise<boolean>
  verifySettledEdge(edge: GroupSettledEdge, pubkey: string): Promise<boolean>
  verifyMessage(message: GroupMessage, pubkey: string): Promise<boolean>
  verifyReaction(reaction: GroupReaction, pubkey: string): Promise<boolean>
  verifyNudge(nudge: GroupNudge, pubkey: string): Promise<boolean>
  verifyPot(pot: GroupPot, pubkey: string): Promise<boolean>
}

/** Schnorr over the canonical messages — what production uses. */
export const schnorrGroupEntryVerifier: GroupEntryVerifier = {
  verifyExpense: verifyExpenseSignature,
  verifyVoid: verifyVoidSignature,
  verifyRound: verifySettlementRoundSignature,
  verifySettledEdge: verifySettledEdgeSignature,
  verifyMessage: verifyMessageSignature,
  verifyReaction: verifyReactionSignature,
  verifyNudge: verifyNudgeSignature,
  verifyPot: verifyGroupPotSignature,
}

export type GroupLedgerWrites = Pick<
  GroupLedgerStore,
  | "addExpense"
  | "addVoid"
  | "addRound"
  | "addSettledEdge"
  | "list"
  | "addMessage"
  | "addReaction"
  | "addNudge"
  | "addPot"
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
    private readonly potPayouts?: GroupPotPayoutResolver,
  ) {}

  async ingest(
    content: unknown,
    senderXmtpAddresses: readonly string[] | undefined,
    own?: OwnAuthor,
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

    const self = ownClaim(own, ledgerAuthorTag(content))
    const gate = await this.senderGate(roster, content, senderXmtpAddresses, self)
    if (gate) return gate

    switch (kind) {
      case "group-expense":
        return this.ingestExpense(groupId, roster, content)
      case "group-expense-void":
        return this.ingestVoid(groupId, roster, content)
      case "group-settlement":
        return this.ingestRound(groupId, roster, content, self)
      case "group-settled":
        return this.ingestSettledEdge(groupId, roster, content, self)
      case "group-message":
        return this.ingestMessage(groupId, roster, content)
      case "group-reaction":
        return this.ingestReaction(groupId, roster, content)
      case "group-nudge":
        return this.ingestNudge(groupId, roster, content)
      case "group-pot":
        return this.ingestPot(groupId, roster, content, self)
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

  /** The tag the message stands on must bind to the DM peer's inbox (or be this wallet's own) and
   * sit in the roster. */
  private async senderGate(
    roster: GroupLedgerRoster,
    content: unknown,
    senderXmtpAddresses: readonly string[] | undefined,
    self: OwnAuthor | null,
  ): Promise<RequestReceiveStatus | null> {
    const senderTag = normalizeGroupTag(ledgerAuthorTag(content))
    if (senderTag.length === 0) return ignored("invalid-group-entry")

    const slot = roster.memberTags.findIndex((t) => normalizeGroupTag(t) === senderTag)
    if (slot < 0) return ignored("not-a-group-member")

    if (self) {
      const memberAddress = roster.memberAddresses?.[slot]
      return memberAddress && memberAddress.toLowerCase() !== self.l2Address.toLowerCase()
        ? ignored("sender-binding-mismatch")
        : null
    }

    let identity
    try {
      identity = await this.binding.resolveTagIdentity(senderTag)
    } catch (cause) {
      this.logger.warn("[GroupLedgerIngest] binding resolver threw", { cause: String(cause) })
      return { status: "deferred", reason: "binding-resolver-unavailable" }
    }
    if (!identity?.xmtpAddress) return ignored("sender-unresolved")
    const memberAddress = roster.memberAddresses?.[slot]
    const addressMismatch =
      !!memberAddress &&
      (!identity.l2Address || identity.l2Address.toLowerCase() !== memberAddress.toLowerCase())
    if (!hasAddress(senderXmtpAddresses ?? [], identity.xmtpAddress) || addressMismatch) {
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
    self: OwnAuthor | null,
  ): Promise<RequestReceiveStatus> {
    const round = parseGroupSettlementWire(content)
    if (!round || round.groupId !== groupId) return ignored("invalid-group-entry")

    const pubkey = this.pubkeyFor(roster, round.proposedBy)
    if (!pubkey) return ignored("not-a-group-member")
    if (!(await this.verifier.verifyRound(round, pubkey))) return ignored("invalid-group-entry")

    // This wallet proposed it on another device, against a ledger this one may not fully hold.
    if (self && ownClaim(self, round.proposedBy)) {
      const { inserted } = await this.store.addRound(groupId, round)
      return inserted ? { status: "accepted", kind: "group-settlement" } : { status: "duplicate" }
    }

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
    self: OwnAuthor | null,
  ): Promise<RequestReceiveStatus> {
    const edge = parseGroupSettledWire(content)
    if (!edge || edge.groupId !== groupId) return ignored("invalid-group-entry")

    const ledger = await this.store.list(groupId)
    // This wallet's own edge may name a round this device has not received yet.
    const round = resolveSettledEdgeRound(edge, ledger.rounds) ?? (self ? edge.round : null)
    if (!round) {
      if (self) return ignored("invalid-group-entry")
      return this.ingestPayoutEdge(groupId, roster, content, edge, ledger, self)
    }

    // Only the payer announces their own transfer. Without a signature the binding gate is the only
    // evidence, and it only speaks for the sender — so the sender must be the payer.
    const pubkey = this.pubkeyFor(roster, edge.fromTag)
    if (!pubkey) return ignored("not-a-group-member")
    if (edge.signature) {
      // A pot payout can settle a round someone opened in Settle up; its executor signs that edge.
      if (!(await this.verifier.verifySettledEdge(edge, pubkey))) {
        return this.ingestPayoutEdge(groupId, roster, content, edge, ledger, self)
      }
    } else if (normalizeGroupTag(ledgerAuthorTag(content)) !== normalizeGroupTag(edge.fromTag)) {
      return ignored("invalid-group-entry")
    }

    return this.storeSettledEdge(groupId, edge, round)
  }

  /**
   * An edge a pot payout settled. Whoever ran the payout announces it, so the sender's key signs;
   * the evidence is the approved payout and this device's own ledger, not the announcer's word.
   * This wallet's own announcement needs only its signature.
   */
  private async ingestPayoutEdge(
    groupId: string,
    roster: GroupLedgerRoster,
    content: unknown,
    edge: GroupSettledEdge,
    ledger: Awaited<ReturnType<GroupLedgerWrites["list"]>>,
    self: OwnAuthor | null,
  ): Promise<RequestReceiveStatus> {
    const round = edge.round
    if (!round || !edge.signature || (!self && !this.potPayouts)) {
      return ignored("settlement-plan-mismatch")
    }
    const pubkey = this.pubkeyFor(roster, ledgerAuthorTag(content) ?? "")
    if (!pubkey) return ignored("not-a-group-member")
    if (!(await this.verifier.verifySettledEdge(edge, pubkey))) {
      return ignored("invalid-group-entry")
    }
    if (self) return this.storeSettledEdge(groupId, edge, round)
    let payouts: PotPayoutEvidence[]
    try {
      payouts = await this.potPayouts!.resolvePotPayouts(groupId, round)
    } catch (cause) {
      this.logger.warn("[GroupLedgerIngest] pot payout resolver threw", { cause: String(cause) })
      return ignored("settlement-plan-mismatch")
    }
    const verdict = verifyPotPayoutEdge(edge, payouts, {
      groupId,
      roster: roster.memberTags,
      expenses: ledger.expenses,
      settled: ledger.settled.filter((e) => e.round !== round),
    })
    if (!verdict.ok) {
      this.logger.warn("[GroupLedgerIngest] pot payout edge refused", {
        groupId,
        round,
        reason: verdict.reason,
      })
      return ignored("settlement-plan-mismatch")
    }
    return this.storeSettledEdge(groupId, edge, round)
  }

  private async storeSettledEdge(
    groupId: string,
    edge: GroupSettledEdge,
    round: string,
  ): Promise<RequestReceiveStatus> {
    const { inserted } = await this.store.addSettledEdge(groupId, {
      ...edge,
      round,
      settledAt: edge.settledAt ?? Date.now(),
    })
    return inserted ? { status: "accepted", kind: "group-settled" } : { status: "duplicate" }
  }

  private async ingestMessage(
    groupId: string,
    roster: GroupLedgerRoster,
    content: unknown,
  ): Promise<RequestReceiveStatus> {
    const message = parseGroupMessageWire(content)
    if (!message || message.groupId !== groupId) return ignored("invalid-group-entry")
    if (new TextEncoder().encode(message.text).length > GROUP_MESSAGE_MAX_BYTES) {
      return ignored("invalid-group-entry")
    }
    const pubkey = this.pubkeyFor(roster, message.sentBy)
    if (!pubkey) return ignored("not-a-group-member")
    if (!(await this.verifier.verifyMessage(message, pubkey))) return ignored("invalid-group-entry")
    const { inserted } = await this.store.addMessage(groupId, message)
    return inserted ? { status: "accepted", kind: "group-message" } : { status: "duplicate" }
  }

  /** The target is not checked: a reaction can arrive before what it reacts to, and one aimed at
   * nothing stays inert. */
  private async ingestReaction(
    groupId: string,
    roster: GroupLedgerRoster,
    content: unknown,
  ): Promise<RequestReceiveStatus> {
    const reaction = parseGroupReactionWire(content)
    if (!reaction || reaction.groupId !== groupId) return ignored("invalid-group-entry")
    const pubkey = this.pubkeyFor(roster, reaction.reactedBy)
    if (!pubkey) return ignored("not-a-group-member")
    if (!(await this.verifier.verifyReaction(reaction, pubkey))) {
      return ignored("invalid-group-entry")
    }
    const { inserted } = await this.store.addReaction(groupId, reaction)
    return inserted ? { status: "accepted", kind: "group-reaction" } : { status: "duplicate" }
  }

  private async ingestNudge(
    groupId: string,
    roster: GroupLedgerRoster,
    content: unknown,
  ): Promise<RequestReceiveStatus> {
    const nudge = parseGroupNudgeWire(content)
    if (!nudge || nudge.groupId !== groupId) return ignored("invalid-group-entry")
    if (normalizeGroupTag(nudge.fromTag) === normalizeGroupTag(nudge.toTag)) {
      return ignored("invalid-group-entry")
    }
    if (!this.pubkeyFor(roster, nudge.toTag)) return ignored("not-a-group-member")
    const pubkey = this.pubkeyFor(roster, nudge.fromTag)
    if (!pubkey) return ignored("not-a-group-member")
    if (!(await this.verifier.verifyNudge(nudge, pubkey))) return ignored("invalid-group-entry")
    const { inserted } = await this.store.addNudge(groupId, nudge)
    return inserted ? { status: "accepted", kind: "group-nudge" } : { status: "duplicate" }
  }

  private async ingestPot(
    groupId: string,
    roster: GroupLedgerRoster,
    content: unknown,
    self: OwnAuthor | null,
  ): Promise<RequestReceiveStatus> {
    const pot = parseGroupPotWire(content)
    if (!pot || pot.groupId !== groupId) return ignored("invalid-group-entry")
    const pubkey = this.pubkeyFor(roster, pot.by)
    if (!pubkey) return ignored("not-a-group-member")
    // This device's roster may still lack a member the starting device had.
    if (!self && groupPotProblem(pot, roster)) return ignored("invalid-group-entry")
    if (!(await this.verifier.verifyPot(pot, pubkey))) return ignored("invalid-group-entry")
    const { inserted } = await this.store.addPot(groupId, pot)
    return inserted ? { status: "accepted", kind: "group-pot" } : { status: "duplicate" }
  }
}
