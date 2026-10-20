/**
 * Routes one decoded payment-request message into `RequestStoreWrites`: the request lifecycle
 * (`request` / `request-declined` / `request-accepted`) directly, and `pot-signature` plus the
 * group-ledger kinds through their verified ingests. The optional sender policy skips refused
 * requesters; the optional tag-binding gate skips peer mismatches and defers transport failures.
 * Fulfillment never arrives here — `requestFulfillmentReconciler` joins it from the on-chain
 * `Transfer.meta`. `process` never throws — store errors become `deferred` for retry. Idempotency
 * lives in the store.
 */

import { plainText } from "@obsidion/core/text"
import { sanitizeJoinerAddress } from "../core/joinerAddress.js"
import { potKindOf } from "../core/potKind.js"
import { sanitizePotName } from "../core/potName.js"
import type { TokenTransaction } from "../types/transactions.js"
import { isGroupLedgerKind } from "../core/services/groups/ledgerWire.js"
import { hasAddress, ownClaim } from "./tagForwardResolver.js"
import type {
  GroupLedgerIngestLike,
  IncomingRequestInput,
  OwnAuthor,
  OwnInboxResolver,
  PotJoinIngestLike,
  PotSavingsIngestLike,
  PotSignatureIngestLike,
  RequestReceiveInput,
  RequestReceiveStatus,
  RequestSenderPolicy,
  RequestStoreWrites,
  RequestTagBindingResolver,
  StoredRequestView,
} from "./requestReceiverTypes.js"

export type RequestReceiverLogger = {
  warn(message: string, context?: Record<string, unknown>): void
}

const noopLogger: RequestReceiverLogger = { warn: () => undefined }

/** Verified receive satisfies a request: matching token (when both set) and sufficient amount. Requested `0`/unset = any amount. */
export function fulfillmentSatisfiesRequest(
  request: Pick<StoredRequestView, "amount" | "amountAtomic" | "tokenDecimals" | "tokenAddress">,
  tx: TokenTransaction,
): boolean {
  if (
    request.tokenAddress &&
    tx.token.address &&
    request.tokenAddress.toLowerCase() !== tx.token.address.toLowerCase()
  ) {
    return false
  }
  // Base-unit compare when both sides carry raw amounts. `tx.token.amount` is a display float
  // scaled by the sender's wire-asserted decimals, so it must never decide fulfillment on its own —
  // a payer asserting decimals:0 would let dust satisfy the request.
  if (request.amountAtomic != null && tx.amountAtomic != null) {
    try {
      return BigInt(tx.amountAtomic) >= BigInt(request.amountAtomic)
    } catch {
      // Malformed raw amount: fall through to the display compare.
    }
  }
  const requested =
    request.amountAtomic != null && request.tokenDecimals != null
      ? Number(request.amountAtomic) / 10 ** request.tokenDecimals
      : request.amount ?? 0
  if (!(requested > 0)) return true
  return tx.token.amount >= requested - requested * 1e-9
}

export class RequestReceiver {
  constructor(
    private readonly store: RequestStoreWrites,
    private readonly logger: RequestReceiverLogger = noopLogger,
    /** Optional: accept only if the claimed tag's bootstrap address is on the DM peer's inbox. */
    private readonly binding?: RequestTagBindingResolver,
    /** Optional: checked before the binding, so a refused requester costs no Registry read. */
    private readonly senders?: RequestSenderPolicy,
    /** Optional: verified `pot-signature` ingestion; without it those messages are ignored. */
    private readonly potSignatures?: PotSignatureIngestLike,
    /** Optional: verified group-ledger ingestion; without it those messages are ignored. */
    private readonly groupLedger?: GroupLedgerIngestLike,
    /** Optional: verified `pot-join` ingestion; without it those messages are ignored. */
    private readonly potJoins?: PotJoinIngestLike,
    /** Optional: verified pot savings ingestion (tickets, addresses, outsider payouts). */
    private readonly potSavings?: PotSavingsIngestLike,
    /** Optional: this wallet's own inbox, so what it sent from another device lands here too. */
    private readonly own?: OwnInboxResolver,
  ) {}

  async process(input: RequestReceiveInput): Promise<RequestReceiveStatus> {
    try {
      return await this.run(input)
    } catch (cause) {
      this.logger.warn("[RequestReceiver] store write threw", { cause: describeCause(cause) })
      return { status: "deferred", reason: "store-write-failure" }
    }
  }

  private async run({
    content,
    senderXmtpAddresses,
    senderInboxId,
  }: RequestReceiveInput): Promise<RequestReceiveStatus> {
    const self = await this.ownAuthor(senderInboxId)
    // The group-ledger kinds ride the same content type but carry no `requestId`, so they route
    // ahead of the request state machine.
    if (isGroupLedgerKind(content.kind)) {
      if (!this.groupLedger) return { status: "ignored", reason: "group-ledger-unavailable" }
      return this.groupLedger.ingest(content, senderXmtpAddresses, self)
    }
    switch (content.kind) {
      case "request": {
        if (ownClaim(self, content.requesterTag)) return this.recordOwn(requestInput(content))
        if (!(await this.admits(content.requesterTag))) {
          return { status: "ignored", reason: "sender-not-admitted" }
        }
        if (this.binding) {
          const gate = await this.bindingGate(content.requesterTag, senderXmtpAddresses)
          if (gate) return gate
        }
        const { inserted } = await this.store.addIncomingRequest(requestInput(content))
        if (inserted) return { status: "accepted", kind: "request" }
        if (potKindOf(content) === "group" && content.link && this.store.replaceGroupLink) {
          const { applied } = await this.store.replaceGroupLink(
            content.requestId,
            content.requesterTag,
            content.link,
          )
          if (applied) return { status: "accepted", kind: "request" }
        }
        return { status: "duplicate" }
      }
      case "request-declined": {
        const gate = await this.flipGate(content.requestId, senderXmtpAddresses)
        if (gate) return gate
        const { applied } = await this.store.applyStatus(content.requestId, "declined")
        return applied
          ? { status: "accepted", kind: "request-declined" }
          : { status: "ignored", reason: "no-matching-request" }
      }
      case "request-accepted": {
        // The address the joiner states for themselves. Only they know which account they actually
        // joined with, so it beats whatever the creator's contact entry holds.
        const joinerL2Address = sanitizeJoinerAddress(
          (content as { joinerL2Address?: unknown }).joinerL2Address,
        )
        // Invite-link join: no row exists for this member yet, so the joiner's own tag is the
        // binding anchor and the row is created accepted. This wallet's own join is never one.
        if (
          content.joinerTag &&
          !ownClaim(self, content.joinerTag) &&
          this.store.addLinkJoin &&
          this.store.findById
        ) {
          const existing = await this.store.findById(content.requestId)
          if (existing === null) {
            if (this.binding) {
              const gate = await this.bindingGate(content.joinerTag, senderXmtpAddresses)
              if (gate) return gate
            }
            const { inserted } = await this.store.addLinkJoin({
              requestId: content.requestId,
              joinerTag: content.joinerTag,
              networkId: content.networkId,
              signingPubkey: content.signingPubkey,
              joinerL2Address,
              potKind: potKindOf(content),
            })
            return inserted
              ? { status: "accepted", kind: "request-accepted" }
              : { status: "duplicate" }
          }
        }
        const gate = await this.flipGate(content.requestId, senderXmtpAddresses)
        if (gate) return gate
        const patch =
          content.signingPubkey || joinerL2Address
            ? { signingPubkey: content.signingPubkey, joinerL2Address }
            : undefined
        const { applied } = await this.store.applyStatus(
          content.requestId,
          "accepted",
          undefined,
          patch,
        )
        return applied
          ? { status: "accepted", kind: "request-accepted" }
          : { status: "ignored", reason: "no-matching-request" }
      }
      case "pot-signature":
        if (!this.potSignatures) {
          return { status: "ignored", reason: "pot-signatures-unavailable" }
        }
        return this.potSignatures.ingest(content, senderXmtpAddresses, self)
      case "pot-join":
        if (!this.potJoins) return { status: "ignored", reason: "pot-joins-unavailable" }
        return this.potJoins.ingest(content, senderXmtpAddresses, self)
      case "pot-payout-ticket":
      case "pot-paid":
        if (!this.potSavings) return { status: "ignored", reason: "pot-savings-unavailable" }
        return this.potSavings.ingest(content, senderXmtpAddresses, self)
    }
  }

  /** This wallet, when the authenticated sender inbox is its own; otherwise undefined. */
  private async ownAuthor(senderInboxId: string | undefined): Promise<OwnAuthor | undefined> {
    if (!this.own || !senderInboxId) return undefined
    try {
      const me = await this.own.resolveOwnInbox()
      if (!me || me.inboxId !== senderInboxId) return undefined
      return { tag: me.tag, l2Address: me.l2Address }
    } catch (cause) {
      this.logger.warn("[RequestReceiver] own inbox resolver threw", {
        cause: describeCause(cause),
      })
      return undefined
    }
  }

  private async recordOwn(input: IncomingRequestInput): Promise<RequestReceiveStatus> {
    const result = this.store.recordOwnRequest ? await this.store.recordOwnRequest(input) : null
    if (!result) return { status: "ignored", reason: "own-message" }
    return result.inserted ? { status: "accepted", kind: "request" } : { status: "duplicate" }
  }

  private async admits(tag: string): Promise<boolean> {
    if (!this.senders) return true
    try {
      return await this.senders.admitsRequester(tag)
    } catch (cause) {
      this.logger.warn("[RequestReceiver] sender policy threw — request admitted", {
        tag,
        cause: describeCause(cause),
      })
      return true
    }
  }

  /** Tag check for a declined flip: the peer must own the row's `contactTag`. */
  private async flipGate(
    requestId: string,
    peers: readonly string[] | undefined,
  ): Promise<RequestReceiveStatus | null> {
    if (!this.binding || !this.store.findById) return null
    const row = await this.store.findById(requestId)
    if (!row) return { status: "ignored", reason: "no-matching-request" }
    return this.bindingGate(row.contactTag, peers)
  }

  /** Null when `tag`'s bootstrap address is on the peer's inbox; a skip/defer status otherwise. */
  private async bindingGate(
    tag: string,
    peers: readonly string[] | undefined,
  ): Promise<RequestReceiveStatus | null> {
    let published: string | null
    try {
      published = await this.binding!.resolveXmtpBinding(tag)
    } catch (cause) {
      this.logger.warn("[RequestReceiver] binding resolver threw", {
        tag,
        cause: describeCause(cause),
      })
      return { status: "deferred", reason: "binding-resolver-unavailable" }
    }
    if (!published || !hasAddress(peers ?? [], published)) {
      this.logger.warn("[RequestReceiver] sender binding mismatch — message skipped", {
        tag,
        peers: peers ?? [],
        published,
      })
      return { status: "ignored", reason: "sender-binding-mismatch" }
    }
    return null
  }
}

/** A `request` as the store takes it, sanitized the same way on every path. */
function requestInput(
  content: Extract<RequestReceiveInput["content"], { kind: "request" }>,
): IncomingRequestInput {
  return {
    requestId: content.requestId,
    requesterTag: content.requesterTag,
    amountAtomic: content.amountAtomic,
    decimals: content.decimals,
    tokenAddress: content.token,
    tokenSymbol: content.tokenSymbol,
    networkId: content.networkId,
    note: content.note && plainText(content.note),
    link: content.link,
    invite: content.invite,
    potMode: content.potMode,
    potKind: potKindOf(content),
    potName: sanitizePotName((content as { potName?: unknown }).potName),
    expiresAt: content.expiresAt,
  }
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}: ${cause.message}`
  return String(cause)
}
