import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type { StoredRequest } from "../engine/messaging/requests.js"
import type { IncomingRequestInput } from "./requestReceiverTypes.js"

export function incomingRequestToRow(input: IncomingRequestInput, now: number): StoredRequest {
  return {
    id: input.requestId,
    contactTag: input.requesterTag,
    asset: input.tokenSymbol ?? WALLET_TOKEN_SYMBOL,
    direction: "incoming",
    status: "pending",
    createdAt: input.sentAt !== undefined && input.sentAt > 0 ? Math.min(input.sentAt, now) : now,
    kind: "contact",
    tokenAddress: input.tokenAddress,
    amountAtomic: input.amountAtomic,
    tokenDecimals: input.decimals,
    note: input.note,
    expiresAt: input.expiresAt,
    networkId: input.networkId,
    ...(input.splitShare && { splitShare: true }),
  }
}
