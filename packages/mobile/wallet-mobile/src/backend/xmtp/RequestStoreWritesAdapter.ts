/**
 * Adapter from the front-core `RequestStoreWrites` port to the mobile
 * `RequestStorage`. front-core can't import the RN AsyncStorage-backed store,
 * so `RequestReceiver` takes this injected port. Incoming requests are written
 * as `direction:"incoming"`, `kind:"contact"` rows; the atomic amount is
 * converted to the USD number the chat bubbles render.
 */

import type {
  IncomingRequestInput,
  RequestStoreWrites,
  RequestTerminalStatus,
  StoredRequestView,
} from "@obsidion/front-core"

import { RequestStorage, type PaymentRequest } from "../../utils/requestStorage"

export function createRequestStoreWrites(): RequestStoreWrites {
  return {
    async findById(requestId: string): Promise<StoredRequestView | null> {
      const row = await RequestStorage.findById(requestId)
      return row
        ? {
            contactTag: row.contactTag,
            direction: row.direction,
            amount: row.amount,
            amountAtomic: row.amountAtomic,
            tokenDecimals: row.tokenDecimals,
            tokenAddress: row.tokenAddress,
          }
        : null
    },

    recordFulfillmentClaim: (requestId: string, txHash: string) =>
      RequestStorage.recordFulfillmentClaim(requestId, txHash),

    async addIncomingRequest(input: IncomingRequestInput): Promise<{ inserted: boolean }> {
      const amount = Number(input.amountAtomic) / 10 ** input.decimals
      const request: PaymentRequest = {
        id: input.requestId,
        contactTag: input.requesterTag,
        amount: Number.isFinite(amount) ? amount : 0,
        asset: input.tokenSymbol ?? "BOLD",
        direction: "incoming",
        status: "pending",
        createdAt: Date.now(),
        kind: "contact",
        tokenAddress: input.tokenAddress,
        amountAtomic: input.amountAtomic,
        note: input.note,
        expiresAt: input.expiresAt,
        networkId: input.networkId,
      }
      return RequestStorage.addIfAbsent(request)
    },

    async applyStatus(
      requestId: string,
      status: RequestTerminalStatus,
      txHash?: string,
    ): Promise<{ applied: boolean }> {
      return RequestStorage.applyStatus(requestId, status, txHash)
    },
  }
}
