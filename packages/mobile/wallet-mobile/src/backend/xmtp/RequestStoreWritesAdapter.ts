/**
 * Adapter from the front-core `RequestStoreWrites` port to the mobile
 * `RequestStorage`. front-core can't import the RN AsyncStorage-backed store,
 * so `RequestReceiver` takes this injected port. Incoming requests are written
 * as `direction:"incoming"`, `kind:"contact"` rows; the atomic amount is
 * converted to the USD number the chat bubbles render.
 */

import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type {
  IncomingRequestInput,
  RequestStoreWrites,
  RequestTerminalStatus,
} from "@obsidion/front-core"

import { RequestStorage, type PaymentRequest } from "../../utils/requestStorage"

export function createRequestStoreWrites(): RequestStoreWrites {
  return {
    findById: (requestId: string) => RequestStorage.findById(requestId),

    recordFulfillmentClaim: (requestId: string, txHash: string) =>
      RequestStorage.recordFulfillmentClaim(requestId, txHash),

    async addIncomingRequest(input: IncomingRequestInput): Promise<{ inserted: boolean }> {
      const amount = Number(input.amountAtomic) / 10 ** input.decimals
      const request: PaymentRequest = {
        id: input.requestId,
        contactTag: input.requesterTag,
        amount: Number.isFinite(amount) ? amount : 0,
        asset: input.tokenSymbol ?? WALLET_TOKEN_SYMBOL,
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
