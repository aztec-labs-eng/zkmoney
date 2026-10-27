import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type { PaymentRequest } from "../core/storages/RequestStorage.js"
import type { RecurringRequest } from "../core/storages/RecurringRequestStorage.js"
import type { IncomingRecurringInput, IncomingRequestInput } from "./requestReceiverTypes.js"

/** The receiver-side XMTP request packet mapped to a stored PaymentRequest row. */
export function incomingRequestToRow(input: IncomingRequestInput): PaymentRequest {
  const amount = Number(input.amountAtomic) / 10 ** input.decimals
  return {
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
    tokenDecimals: input.decimals,
    note: input.note,
    expiresAt: input.expiresAt,
    networkId: input.networkId,
  }
}

/** The receiver-side recurring request mapped to a stored series, waiting for the payer to answer. */
export function incomingSeriesToRow(input: IncomingRecurringInput): RecurringRequest {
  const amount = Number(input.amountAtomic) / 10 ** input.decimals
  return {
    id: input.seriesId,
    direction: "incoming",
    contactTag: input.requesterTag,
    amount: Number.isFinite(amount) ? amount : 0,
    asset: input.tokenSymbol ?? WALLET_TOKEN_SYMBOL,
    amountAtomic: input.amountAtomic,
    tokenDecimals: input.decimals,
    tokenAddress: input.tokenAddress,
    networkId: input.networkId,
    ...(input.note !== undefined && { note: input.note }),
    interval: input.interval,
    startAt: input.startAt,
    ...(input.count !== undefined && { count: input.count }),
    ...(input.endsAt !== undefined && { endsAt: input.endsAt }),
    status: "pending",
    createdAt: Date.now(),
  }
}
