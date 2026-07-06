/**
 * Receiver-side orchestrator for the payment-request lifecycle. Takes one
 * decoded `AztecPaymentRequestContent` message and routes it to the injected
 * `RequestStoreWrites` port:
 *
 *   - `request`           → insert an incoming request row (dedup on `requestId`).
 *   - `request-fulfilled` → flip the matching row `→ fulfilled` (+ tx hash).
 *   - `request-declined`  → flip the matching row `→ declined`.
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
} from "./requestReceiverTypes.js"

export type RequestReceiverLogger = {
  warn(message: string, context?: Record<string, unknown>): void
}

const noopLogger: RequestReceiverLogger = { warn: () => undefined }

export class RequestReceiver {
  constructor(
    private readonly store: RequestStoreWrites,
    private readonly logger: RequestReceiverLogger = noopLogger,
  ) {}

  async process(input: RequestReceiveInput): Promise<RequestReceiveStatus> {
    try {
      return await this.run(input)
    } catch (cause) {
      this.logger.warn("[RequestReceiver] store write threw", { cause: describeCause(cause) })
      return { status: "deferred", reason: "store-write-failure" }
    }
  }

  private async run({ content }: RequestReceiveInput): Promise<RequestReceiveStatus> {
    switch (content.kind) {
      case "request": {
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
        const { applied } = await this.store.applyStatus(content.requestId, "declined")
        return applied
          ? { status: "accepted", kind: "request-declined" }
          : { status: "ignored", reason: "no-matching-request" }
      }
    }
  }
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}: ${cause.message}`
  return String(cause)
}
