import { toFailure } from "@obsidion/core/errors"
import {
  buildPaymentRequest,
  buildPaymentRequestDeclined,
  buildPaymentRequestDepositAddress,
  buildPaymentRequestPaidAnotherWay,
} from "@obsidion/sdk"

import type { BroadcastStatus, IXmtpSender } from "./types.js"

export interface AnnounceRequestInput {
  recipientXmtpAddress: string | null | undefined
  requestId: string
  requesterTag: string
  amountAtomic: string | bigint
  token: {
    address: string
    symbol?: string
    decimals: number
  }
  networkId: string
  note?: string
  expiresAt?: number
  splitShare?: boolean
}

export interface SignalDeclinedInput {
  recipientXmtpAddress: string | null | undefined
  requestId: string
  networkId: string
}

export interface SignalPaidAnotherWayInput extends SignalDeclinedInput {
  method: number
}

export interface SignalDepositAddressInput extends SignalDeclinedInput {
  sipaAddress: string
}

export class RequestBroadcaster {
  constructor(private readonly xmtp: IXmtpSender) {}

  async announce(input: AnnounceRequestInput, signal?: AbortSignal): Promise<BroadcastStatus> {
    return this.send(
      input.recipientXmtpAddress,
      () =>
        buildPaymentRequest({
          requestId: input.requestId,
          requesterTag: input.requesterTag,
          amountAtomic: input.amountAtomic,
          token: input.token,
          networkId: input.networkId,
          note: input.note,
          expiresAt: input.expiresAt,
          splitShare: input.splitShare,
        }),
      signal,
    )
  }

  async signalDeclined(input: SignalDeclinedInput): Promise<BroadcastStatus> {
    return this.send(input.recipientXmtpAddress, () =>
      buildPaymentRequestDeclined({
        requestId: input.requestId,
        networkId: input.networkId,
      }),
    )
  }

  async signalPaidAnotherWay(input: SignalPaidAnotherWayInput): Promise<BroadcastStatus> {
    return this.send(input.recipientXmtpAddress, () =>
      buildPaymentRequestPaidAnotherWay({
        requestId: input.requestId,
        networkId: input.networkId,
        method: input.method,
      }),
    )
  }

  async signalDepositAddress(input: SignalDepositAddressInput): Promise<BroadcastStatus> {
    return this.send(input.recipientXmtpAddress, () =>
      buildPaymentRequestDepositAddress({
        requestId: input.requestId,
        networkId: input.networkId,
        sipaAddress: input.sipaAddress,
      }),
    )
  }

  private async send(
    recipientXmtpAddress: string | null | undefined,
    build: () => Parameters<IXmtpSender["sendRequest"]>[1],
    signal?: AbortSignal,
  ): Promise<BroadcastStatus> {
    const aborted: BroadcastStatus = { status: "failed", failure: { code: "aborted" } }
    if (signal?.aborted) return aborted
    const recipient = (recipientXmtpAddress ?? "").trim()
    if (recipient.length === 0) {
      return { status: "skipped", reason: "no-xmtp-address" }
    }

    let reachability: Record<string, boolean>
    try {
      reachability = await this.xmtp.canMessage([recipient])
    } catch (cause) {
      return signal?.aborted ? aborted : failedFrom(cause)
    }
    if (signal?.aborted) return aborted

    if (!isReachable(reachability, recipient)) {
      return { status: "skipped", reason: "recipient-not-reachable" }
    }

    let content
    try {
      content = build()
    } catch (cause) {
      return failedFrom(cause)
    }

    try {
      const messageId = await this.xmtp.sendRequest(recipient, content)
      return { status: "sent", messageId }
    } catch (cause) {
      return failedFrom(cause)
    }
  }
}

function isReachable(map: Record<string, boolean>, address: string): boolean {
  return map[address.toLowerCase()] === true || map[address] === true
}

function failedFrom(cause: unknown): BroadcastStatus {
  return { status: "failed", failure: toFailure(cause, "request.undelivered") }
}
