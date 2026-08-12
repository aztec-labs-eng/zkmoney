/**
 * Receiver-side orchestrator for the payment-request lifecycle. Takes one
 * decoded `AztecPaymentRequestContent` message and routes it to the injected
 * `RequestStoreWrites` port:
 *
 *   - `request`           → insert an incoming request row (dedup on `requestId`).
 *   - `request-fulfilled` → flip the matching row `→ fulfilled` (+ tx hash).
 *   - `request-declined`  → flip the matching row `→ declined`.
 *
 * With a `RequestTagBindingResolver` wired, every route is gated on the authenticated DM peer
 * owning the Registry's published XMTP binding for the claimed tag — a mismatch is skipped
 * (never stored), a resolver transport failure defers (retryable, never an accept).
 *
 * With `VerifiedTransferReads` wired (plus the store's `findById` + `recordFulfillmentClaim`),
 * a `request-fulfilled` signal is additionally **verification-gated, never trusted alone**: the
 * cited tx hash is looked up among verified receive rows — found and satisfying the request's
 * token + amount → flip; found but not satisfying → skipped; not verified yet → only the claim
 * is recorded and the verified-transfer reconciler flips the row when the transfer lands. This
 * also lets unbindable rows (link requests, `contactTag: ""`) accept fulfilment from any peer,
 * since the on-chain check replaces the binding there.
 *
 * Single entry point: `process(input)`. **Never throws** — a store-write throw
 * surfaces as `deferred` so the driver holds its cursor and retries. Idempotency
 * and the monotonic status guard live in the store adapter (the source of
 * truth); the receiver only reports the store's `inserted` / `applied` result.
 *
 * No React Native, no XMTP SDK, no PXE imports — unit-testable with a fake port.
 */

import type {
  RequestReceiveInput,
  RequestReceiveStatus,
  RequestStoreWrites,
  RequestTagBindingResolver,
  StoredRequestView,
  VerifiedReceiveView,
  VerifiedTransferReads,
} from "./requestReceiverTypes.js"

export type RequestReceiverLogger = {
  warn(message: string, context?: Record<string, unknown>): void
}

const noopLogger: RequestReceiverLogger = { warn: () => undefined }

/**
 * Does a verified incoming transfer satisfy a request? Token addresses must
 * match when both sides carry one (older rows may lack it — single-token
 * wallet, so amount is the effective check there). Amounts compare as display
 * numbers — both sides went through the same raw/10^decimals conversion, with
 * a relative epsilon for float drift. Requested `0` (or unset) = "any amount".
 */
export function fulfillmentSatisfiesRequest(
  request: Pick<StoredRequestView, "amount" | "amountAtomic" | "tokenDecimals" | "tokenAddress">,
  tx: VerifiedReceiveView,
): boolean {
  if (
    request.tokenAddress &&
    tx.tokenAddress &&
    request.tokenAddress.toLowerCase() !== tx.tokenAddress.toLowerCase()
  ) {
    return false
  }
  const requested =
    request.amountAtomic != null && request.tokenDecimals != null
      ? Number(request.amountAtomic) / 10 ** request.tokenDecimals
      : (request.amount ?? 0)
  if (!(requested > 0)) return true
  return tx.amount >= requested - requested * 1e-9
}

export class RequestReceiver {
  constructor(
    private readonly store: RequestStoreWrites,
    private readonly logger: RequestReceiverLogger = noopLogger,
    /**
     * When provided, every message is accepted only if the authenticated DM peer matches the
     * Registry's published XMTP binding for the tag it claims (the wire `requesterTag` on a
     * request, the stored row's `contactTag` on a fulfilled/declined flip). Absent = no binding
     * check (a platform that cannot resolve bindings keeps content-only dispatch).
     */
    private readonly binding?: RequestTagBindingResolver,
    /**
     * When provided (together with the store's `findById` + `recordFulfillmentClaim`), a
     * fulfilled signal only flips a row whose cited tx exists as a verified receive and
     * satisfies the request; otherwise it records the claim for the reconciler. Absent =
     * the signal alone flips (legacy platforms).
     */
    private readonly verifiedTransfers?: VerifiedTransferReads,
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
    }
  }

  /**
   * A fulfilled flip. Binding-gated like a decline where the row is bindable
   * (`contactTag` set); verification-gated on top when the verification ports
   * are wired. An unbindable row (link request) with verification wired skips
   * the binding — the on-chain check replaces it; without verification it
   * keeps the strict-skip posture.
   */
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
      if (row.direction && row.direction !== "outgoing") {
        return { status: "ignored", reason: "not-outgoing" }
      }
      const tx = await this.lookupVerifiedReceive(fulfillmentTxHash)
      if (tx) {
        if (!fulfillmentSatisfiesRequest(row, tx)) {
          return { status: "ignored", reason: "fulfillment-mismatch" }
        }
        const { applied } = await this.store.applyStatus(requestId, "fulfilled", fulfillmentTxHash)
        return applied
          ? { status: "accepted", kind: "request-fulfilled", verified: true }
          : { status: "ignored", reason: "no-matching-request" }
      }
      // Transfer not verified (yet). Record the claim; the reconciler flips the
      // row when a verified receive with this hash lands.
      await this.store.recordFulfillmentClaim!(requestId, fulfillmentTxHash)
      return { status: "accepted", kind: "request-fulfilled", verified: false }
    }

    const { applied } = await this.store.applyStatus(requestId, "fulfilled", fulfillmentTxHash)
    return applied
      ? { status: "accepted", kind: "request-fulfilled" }
      : { status: "ignored", reason: "no-matching-request" }
  }

  /** Lookup failures degrade to "not verified yet" — the claim path handles it. */
  private async lookupVerifiedReceive(txHash: string): Promise<VerifiedReceiveView | null> {
    try {
      return await this.verifiedTransfers!.findVerifiedReceive(txHash)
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
