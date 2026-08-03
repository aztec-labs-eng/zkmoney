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
} from "./requestReceiverTypes.js"

export type RequestReceiverLogger = {
  warn(message: string, context?: Record<string, unknown>): void
}

const noopLogger: RequestReceiverLogger = { warn: () => undefined }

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
      case "request-fulfilled": {
        const gate = await this.flipGate(content.requestId, senderXmtpAddress)
        if (gate) return gate
        const { applied } = await this.store.applyStatus(
          content.requestId,
          "fulfilled",
          content.fulfillmentTxHash,
        )
        return applied
          ? { status: "accepted", kind: "request-fulfilled" }
          : { status: "ignored", reason: "no-matching-request" }
      }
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

  /** Binding check for a fulfilled/declined flip: the peer must own the row's `contactTag`. */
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
