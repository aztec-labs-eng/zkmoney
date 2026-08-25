/**
 * Routes one decoded payment-request message into `RequestStoreWrites`.
 * Optional tag-binding + verified-transfer gates skip mismatches and defer transport failures;
 * fulfilment is never trusted from the signal alone. `process` never throws — store errors
 * become `deferred` for retry. Idempotency lives in the store.
 */

import { sanitizeJoinerAddress } from "../core/joinerAddress.js"
import { potKindOf } from "../core/potKind.js"
import { sanitizePotName } from "../core/potName.js"
import type { TransactionStorage } from "../core/storages/TransactionStorage.js"
import type { TokenTransaction } from "../types/transactions.js"
import { isGroupLedgerKind } from "../core/services/groups/ledgerWire.js"
import type {
  GroupLedgerIngestLike,
  PotSignatureIngestLike,
  RequestReceiveInput,
  RequestReceiveStatus,
  RequestStoreWrites,
  RequestTagBindingResolver,
  StoredRequestView,
} from "./requestReceiverTypes.js"

export type RequestReceiverLogger = {
  warn(message: string, context?: Record<string, unknown>): void
}

const noopLogger: RequestReceiverLogger = { warn: () => undefined }

/** Verified receive satisfies a request: matching token (when both set) and amount within float epsilon. Requested `0`/unset = any amount. */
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
    /** Optional: accept only if DM peer owns the Registry XMTP binding for the claimed tag. */
    private readonly binding?: RequestTagBindingResolver,
    /** Optional: flip fulfilled only when the cited tx is a verified matching receive; else record claim. */
    private readonly verifiedTransfers?: Pick<TransactionStorage, "findByTxHash">,
    /** Optional: verified `pot-signature` ingestion; without it those messages are ignored. */
    private readonly potSignatures?: PotSignatureIngestLike,
    /** Optional: verified group-ledger ingestion; without it those messages are ignored. */
    private readonly groupLedger?: GroupLedgerIngestLike,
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
    senderXmtpAddress,
  }: RequestReceiveInput): Promise<RequestReceiveStatus> {
    // The group-ledger kinds ride the same content type but carry no `requestId`, so they route
    // ahead of the request state machine.
    if (isGroupLedgerKind(content.kind)) {
      if (!this.groupLedger) return { status: "ignored", reason: "group-ledger-unavailable" }
      return this.groupLedger.ingest(content, senderXmtpAddress)
    }
    switch (content.kind) {
      case "request": {
        if (this.binding) {
          const gate = await this.bindingGate(content.requesterTag, senderXmtpAddress)
          if (gate) return gate
        }
        const { inserted } = await this.store.addIncomingRequest({
          requestId: content.requestId,
          requesterTag: content.requesterTag,
          amountAtomic: content.amountAtomic,
          decimals: content.decimals,
          tokenAddress: content.token,
          tokenSymbol: content.tokenSymbol,
          networkId: content.networkId,
          note: content.note,
          link: content.link,
          invite: content.invite,
          potMode: content.potMode,
          potKind: potKindOf(content),
          potName: sanitizePotName((content as { potName?: unknown }).potName),
          expiresAt: content.expiresAt,
        })
        return inserted ? { status: "accepted", kind: "request" } : { status: "duplicate" }
      }
      case "request-fulfilled":
        return this.runFulfilled(content.requestId, content.fulfillmentTxHash, senderXmtpAddress)
      case "request-declined": {
        const gate = await this.flipGate(content.requestId, senderXmtpAddress)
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
        // binding anchor and the row is created accepted.
        if (content.joinerTag && this.store.addLinkJoin && this.store.findById) {
          const existing = await this.store.findById(content.requestId)
          if (existing === null) {
            if (this.binding) {
              const gate = await this.bindingGate(content.joinerTag, senderXmtpAddress)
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
        const gate = await this.flipGate(content.requestId, senderXmtpAddress)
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
        return this.potSignatures.ingest(content, senderXmtpAddress)
    }
  }

  /** Fulfilled flip: binding-gated when `contactTag` set; verification-gated when wired (replaces binding for link rows). */
  private async runFulfilled(
    requestId: string,
    fulfillmentTxHash: string,
    peer: string | null | undefined,
  ): Promise<RequestReceiveStatus> {
    const row = this.store.findById ? await this.store.findById(requestId) : undefined
    if (row === null) return { status: "ignored", reason: "no-matching-request" }

    const canVerify =
      row !== undefined && !!this.verifiedTransfers && !!this.store.recordFulfillmentClaim

    if (this.binding && row !== undefined) {
      if (row.contactTag) {
        const gate = await this.bindingGate(row.contactTag, peer)
        if (gate) return gate
      } else if (!canVerify) {
        return { status: "ignored", reason: "sender-binding-mismatch" }
      }
    }

    if (canVerify) {
      // Only the requester's own outgoing rows are remotely fulfillable — the
      // payer flips their incoming row locally when they actually send.
      if (row.direction !== "outgoing") {
        return { status: "ignored", reason: "not-outgoing" }
      }
      const tx = await this.lookupVerifiedReceive(fulfillmentTxHash)
      if (tx) {
        if (!fulfillmentSatisfiesRequest(row, tx)) {
          return { status: "ignored", reason: "fulfillment-mismatch" }
        }
        const { applied } = await this.store.applyStatus(requestId, "fulfilled", fulfillmentTxHash)
        return applied
          ? { status: "accepted", kind: "request-fulfilled" }
          : { status: "ignored", reason: "no-matching-request" }
      }
      // Transfer not verified (yet). Record the claim; the reconciler flips the
      // row when a verified receive with this hash lands.
      await this.store.recordFulfillmentClaim!(requestId, fulfillmentTxHash)
      return { status: "accepted", kind: "request-fulfilled" }
    }

    const { applied } = await this.store.applyStatus(requestId, "fulfilled", fulfillmentTxHash)
    return applied
      ? { status: "accepted", kind: "request-fulfilled" }
      : { status: "ignored", reason: "no-matching-request" }
  }

  /** Lookup failures degrade to "not verified yet" — the claim path handles it. */
  private async lookupVerifiedReceive(txHash: string): Promise<TokenTransaction | null> {
    try {
      const tx = await this.verifiedTransfers!.findByTxHash(txHash)
      return tx?.action === "receive" ? tx : null
    } catch (cause) {
      this.logger.warn("[RequestReceiver] verified-receive lookup threw", {
        cause: describeCause(cause),
      })
      return null
    }
  }

  /** Binding check for a declined flip: the peer must own the row's `contactTag`. */
  private async flipGate(
    requestId: string,
    peer: string | null | undefined,
  ): Promise<RequestReceiveStatus | null> {
    if (!this.binding || !this.store.findById) return null
    const row = await this.store.findById(requestId)
    if (!row) return { status: "ignored", reason: "no-matching-request" }
    return this.bindingGate(row.contactTag, peer)
  }

  /** Null when the peer owns `tag`'s published XMTP binding; a skip/defer status otherwise. */
  private async bindingGate(
    tag: string,
    peer: string | null | undefined,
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
    if (!peer || !published || published.toLowerCase() !== peer.toLowerCase()) {
      this.logger.warn("[RequestReceiver] sender binding mismatch — message skipped", {
        tag,
        peer: peer ?? null,
        published,
      })
      return { status: "ignored", reason: "sender-binding-mismatch" }
    }
    return null
  }
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}: ${cause.message}`
  return String(cause)
}
