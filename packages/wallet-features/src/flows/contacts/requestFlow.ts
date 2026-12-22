import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { bestEffort } from "@obsidion/core/errors"
import {
  isSafeAmountNumber,
  validateAmount,
  type RequestBroadcaster,
  type Requests,
  type StoredRequest,
} from "@obsidion/front-core/headless"
import { Fr } from "@obsidion/sdk"
import { parseUnits } from "viem"

export function newOutgoingRequest(
  contactTag: string,
  amountText: string,
  decimals: number,
  now: number,
  note?: string,
): StoredRequest | null {
  if (!validateAmount(amountText) || !isSafeAmountNumber(amountText)) return null
  let amountAtomic: string
  try {
    amountAtomic = parseUnits(amountText.trim(), decimals).toString()
  } catch {
    return null
  }
  return {
    id: Fr.random().toString(),
    contactTag,
    asset: WALLET_TOKEN_SYMBOL,
    direction: "outgoing",
    status: "pending",
    createdAt: now,
    kind: "contact",
    amountAtomic,
    tokenDecimals: decimals,
    note: note?.trim() || undefined,
  }
}

export interface AnnounceDeps {
  broadcaster: Pick<RequestBroadcaster, "announce">
  resolveXmtpAddress(tag: string): Promise<string | null>
  requesterTag: string
  networkId: string
  token: { address: string; symbol?: string; decimals: number }
}

export async function announceOutgoingRequest(
  request: StoredRequest,
  deps: AnnounceDeps,
): Promise<boolean> {
  return (
    (await bestEffort(
      "request.undelivered",
      (async () => {
        const xmtpAddress = await deps.resolveXmtpAddress(request.contactTag)
        if (!xmtpAddress) return false
        const status = await deps.broadcaster.announce({
          recipientXmtpAddress: xmtpAddress,
          requestId: request.id,
          requesterTag: deps.requesterTag,
          amountAtomic: request.amountAtomic,
          token: deps.token,
          networkId: deps.networkId,
          note: request.note,
          expiresAt: request.expiresAt,
          ...(request.split && { splitShare: true }),
        })
        return status.status === "sent"
      })(),
    )) ?? false
  )
}

export interface DeclineDeps {
  store: Pick<Requests, "get" | "decline">
  broadcaster: Pick<RequestBroadcaster, "signalDeclined"> | null
  resolveXmtpAddress(tag: string): Promise<string | null>
  networkId: string
}

export async function declineIncomingRequest(id: string, deps: DeclineDeps): Promise<boolean> {
  const target = await deps.store.get(id)
  const { applied } = await deps.store.decline(id)
  if (!applied) return false
  if (!deps.broadcaster || !target?.contactTag) return true
  const xmtpAddress = await bestEffort(
    "messaging.failed",
    deps.resolveXmtpAddress(target.contactTag),
  )
  if (!xmtpAddress) return true
  await bestEffort(
    "messaging.failed",
    deps.broadcaster.signalDeclined({
      recipientXmtpAddress: xmtpAddress,
      requestId: id,
      networkId: target.networkId ?? deps.networkId,
    }),
  )
  return true
}
