import { bestEffort, bestEffortSync, WalletError } from "@obsidion/core/errors"
import { plainText } from "@obsidion/core/text"
import type { TokenTransaction } from "../types/transactions.js"
import { normalizeTag } from "../utils/normalizeTag.js"
import { hasAddress } from "./tagForwardResolver.js"
import type {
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

export function fulfillmentSatisfiesRequest(
  request: Pick<StoredRequestView, "amountAtomic" | "tokenAddress">,
  tx: TokenTransaction,
): boolean {
  if (
    request.tokenAddress &&
    tx.token.address &&
    request.tokenAddress.toLowerCase() !== tx.token.address.toLowerCase()
  ) {
    return false
  }
  const owed = request.amountAtomic
  return bestEffortSync("unknown", () => tx.amountAtomic >= BigInt(owed), false)
}

export class RequestReceiver {
  constructor(
    private readonly store: RequestStoreWrites,
    private readonly logger: RequestReceiverLogger = noopLogger,
    private readonly binding?: RequestTagBindingResolver,
    private readonly senders?: RequestSenderPolicy,
  ) {}

  async process(input: RequestReceiveInput): Promise<RequestReceiveStatus> {
    return (
      (await bestEffort("storage.unavailable", this.run(input))) ?? {
        status: "deferred",
        reason: "store-write-failure",
      }
    )
  }

  private async run({
    content,
    senderXmtpAddresses,
    sentAt,
  }: RequestReceiveInput): Promise<RequestReceiveStatus> {
    switch (content.kind) {
      case "request": {
        const requesterTag = normalizeTag(content.requesterTag)
        if (!requesterTag) return { status: "ignored", reason: "invalid-requester-tag" }
        if (!(await this.admits(requesterTag))) {
          return { status: "ignored", reason: "sender-not-admitted" }
        }
        if (this.binding) {
          const gate = await this.bindingGate(requesterTag, senderXmtpAddresses)
          if (gate) return gate
        }
        const { inserted, overBudget } = await this.store.addIncomingRequest({
          requestId: content.requestId,
          requesterTag,
          amountAtomic: content.amountAtomic,
          decimals: content.decimals,
          tokenAddress: content.token,
          tokenSymbol: content.tokenSymbol,
          networkId: content.networkId,
          note: content.note && plainText(content.note),
          expiresAt: content.expiresAt,
          splitShare: content.splitShare,
          sentAt,
        })
        if (overBudget) return { status: "ignored", reason: "over-budget" }
        return inserted ? { status: "accepted", kind: "request" } : { status: "duplicate" }
      }
      case "request-declined": {
        const gate = await this.flipGate(content.requestId, senderXmtpAddresses)
        if (gate) return gate
        const { applied } = await this.store.decline(content.requestId)
        return applied
          ? { status: "accepted", kind: "request-declined" }
          : { status: "ignored", reason: "no-matching-request" }
      }
      case "request-paid-another-way": {
        const { applied } = await this.store.claimPaidAnotherWay(
          content.requestId,
          content.method,
          sentAt,
        )
        return applied
          ? { status: "accepted", kind: content.kind }
          : { status: "ignored", reason: "no-matching-request" }
      }
      case "request-deposit-address": {
        const { applied } = await this.store.setDepositAddress(
          content.requestId,
          content.sipaAddress,
        )
        return applied
          ? { status: "accepted", kind: content.kind }
          : { status: "ignored", reason: "no-matching-request" }
      }
    }
  }

  private async admits(tag: string): Promise<boolean> {
    if (!this.senders) return true
    return (
      (await bestEffort(
        "contact.unavailable",
        this.senders.admitsRequester(tag).catch((error: unknown) => {
          throw new WalletError("contact.unavailable", tag, { cause: error })
        }),
      )) ?? true
    )
  }

  private async flipGate(
    requestId: string,
    peers: readonly string[] | undefined,
  ): Promise<RequestReceiveStatus | null> {
    if (!this.binding || !this.store.findById) return null
    const row = await this.store.findById(requestId)
    if (!row) return { status: "ignored", reason: "no-matching-request" }
    return this.bindingGate(row.contactTag, peers)
  }

  private async bindingGate(
    tag: string,
    peers: readonly string[] | undefined,
  ): Promise<RequestReceiveStatus | null> {
    const published = await bestEffort(
      "contact.unavailable",
      this.binding!.resolveXmtpBinding(tag).catch((error: unknown) => {
        throw new WalletError("contact.unavailable", tag, { cause: error })
      }),
    )
    if (published === undefined)
      return { status: "deferred", reason: "binding-resolver-unavailable" }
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
