/**
 * Orchestrator for the payment-request lifecycle over XMTP: announce a request
 * to a contact, signal back to the requester a decline, or a split share's payer's other way
 * to pay, and signal a cancel to the payer. (Fulfillment rides the on-chain `Transfer.meta`, not
 * XMTP.)
 *
 * Five entry points — `announce`, `signalDeclined`, `signalCancelled`,
 * `signalPaidAnotherWay`, `signalDepositAddress`. Each
 * follows one pipeline: resolve `canMessage`, build the
 * codec content, ship it through the injected `IXmtpSender`, and return a
 * discriminated `BroadcastStatus`. **Never throws** — every failure surface is
 * a status so callers pick their own UI policy. No retry, no persistence.
 *
 * Depends only on `@obsidion/sdk`'s pure builders + the injected `IXmtpSender`
 * adapter — no XMTP SDK, no PXE imports. The platform supplies the real
 * adapter; tests use a hand-rolled fake.
 */

import { toFailure } from "@obsidion/core/errors"
import {
  buildPaymentRequest,
  buildPaymentRequestCancelled,
  buildPaymentRequestDeclined,
  buildPaymentRequestDepositAddress,
  buildPaymentRequestPaidAnotherWay,
} from "@obsidion/sdk"

import type { BroadcastStatus, IXmtpSender } from "./types.js"

/** Inputs to `announce` — mirrors the shape needed to build a `request`. */
export interface AnnounceRequestInput {
  /** Requester's resolved XMTP address (from the ens-gateway tag lookup). */
  recipientXmtpAddress: string | null | undefined
  /** Join key minted by the requester (`0x`-hex field); echoed back on decline, rides `Transfer.meta` on fulfillment. */
  requestId: string
  /** Requester's normalized Aztec tag — the payee. */
  requesterTag: string
  /** Amount in the token's smallest units. `0` = "any amount". */
  amountAtomic: string | bigint
  /** The token's on-chain address (hex) and UI metadata. */
  token: {
    address: string
    symbol?: string
    decimals: number
  }
  /** Aztec network the request targets. */
  networkId: string
  /** Optional short note, ≤500 chars per the content-type schema. */
  note?: string
  /** Optional soft expiry (epoch ms). */
  expiresAt?: number
  /** The payer's share of a split bill. */
  splitShare?: boolean
}

/** Inputs to `signalDeclined` — sent by the payer back to the requester. */
export interface SignalDeclinedInput {
  recipientXmtpAddress: string | null | undefined
  requestId: string
  networkId: string
}

/** A split share's payer, back to the requester: the pay method they say they used. */
export interface SignalPaidAnotherWayInput extends SignalDeclinedInput {
  method: number
}

/** A split share's payer, back to the requester: the deposit address they were shown. */
export interface SignalDepositAddressInput extends SignalDeclinedInput {
  sipaAddress: string
}

export class RequestBroadcaster {
  constructor(private readonly xmtp: IXmtpSender) {}

  /** Sends nothing once `signal` has fired: the request then fails `aborted`. */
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

  /** Sent by the requester to the payer: the request is withdrawn. Same inputs as a decline. */
  async signalCancelled(input: SignalDeclinedInput): Promise<BroadcastStatus> {
    return this.send(input.recipientXmtpAddress, () =>
      buildPaymentRequestCancelled({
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

  /**
   * Shared pipeline: reachability check → build (may throw on malformed input)
   * → send. The `build` thunk is deferred so a builder throw surfaces as
   * `failed`, not an escaping exception. A `signal` that fired before the send
   * stops it, as `aborted`, whatever the reachability check answered.
   */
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
