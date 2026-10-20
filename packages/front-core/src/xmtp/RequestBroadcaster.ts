/**
 * Orchestrator for the payment-request lifecycle over XMTP: announce a request or a pot invite to a
 * contact, signal a decline or an accept back to the requester, and gossip a pot proposal approval
 * or join attestation to the roster. (Fulfillment rides the on-chain `Transfer.meta`, not XMTP.)
 *
 * Every entry point follows one pipeline: resolve `canMessage`, build the codec content, ship it
 * through the injected `IXmtpSender`, and return a discriminated `BroadcastStatus`. **Never
 * throws** — every failure surface is a status so callers pick their own UI policy. No retry, no
 * persistence.
 *
 * Depends only on `@obsidion/sdk`'s pure builders + the injected `IXmtpSender`
 * adapter — no XMTP SDK, no PXE imports. The platform supplies the real
 * adapter; tests use a hand-rolled fake.
 */

import {
  buildPaymentRequest,
  buildPaymentRequestAccepted,
  buildPaymentRequestDeclined,
  buildPotAddress,
  buildPotJoin,
  buildPotPaid,
  buildPotPayoutTicket,
  buildPotSignature,
  type PayoutTicketWire,
  type PotPayoutModeWire,
  type PotProposalWire,
} from "@obsidion/sdk"

import type { PotKind } from "../core/potKind.js"
import type { BroadcastStatus, IXmtpSender } from "./types.js"

/** `potName` is display-only and optional on every message that carries it. */
type WithPotName<T> = T & { potName?: string }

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
  /** Optional paylink URL this request points at (e.g. a shared-pot link). */
  link?: string
  /** Marks the request as a shared-pot invitation rather than a bill. */
  invite?: "split-pot"
  /** Pot invites: the payout policy the invitee agrees to. */
  potMode?: PotPayoutModeWire
  /** Whether the invite is to a pot or a group. Omit for a pot. */
  potKind?: PotKind
  /** The pot's or group's user-given name, for the invitee's chat bubble. */
  potName?: string
  /** Optional soft expiry (epoch ms). */
  expiresAt?: number
}

/** Inputs to `signalDeclined` — sent by the payer back to the requester. */
export interface SignalDeclinedInput {
  recipientXmtpAddress: string | null | undefined
  requestId: string
  networkId: string
}

/** Inputs to `signalAccepted` — sent by a pot invitee back to the creator on join. */
export interface SignalAcceptedInput {
  recipientXmtpAddress: string | null | undefined
  requestId: string
  networkId: string
  /** The joiner's pot-signing pubkey; the creator commits it into the pot at setup. */
  signingPubkey?: string
  /** Invite-link joins: the joiner's own tag (the creator has no row for them yet). */
  joinerTag?: string
  /** The joiner's own L2 address. Only the joiner knows which account they joined with, so the
   * creator seats this rather than whatever their contact entry holds. */
  joinerL2Address?: string
  /** Whether the joined invite was a pot or a group. Omit for a pot. */
  potKind?: PotKind
}

/** Inputs to `broadcastPotSignature` — one member's approval of a proposal, sent to another member. */
export interface BroadcastPotSignatureInput {
  recipientXmtpAddress: string | null | undefined
  potAddress: string
  networkId: string
  proposalHash: string
  /** `potProposalToWire` form. */
  proposal: PotProposalWire
  /** Shared by proposals approved together in one click. */
  bundleId?: string
  memberIndex: number
  senderTag: string
  signature: string
  /** Whether the signature is for a pot or a group payout. Omit for a pot. */
  potKind?: PotKind
  /** The pot's or group's user-given name, for the receiver's display. */
  potName?: string
}

/** Inputs to `broadcastPotJoin` — one member's join attestation, sent to another member. */
export interface BroadcastPotJoinInput {
  recipientXmtpAddress: string | null | undefined
  potAddress: string
  networkId: string
  memberIndex: number
  member: string
  l1Account: string
  senderTag: string
  signature: string
  /** A pot that saves: the joiner's first payout ticket. */
  payoutTicket?: PayoutTicketWire
}

type PotSavingsBroadcast<T extends (...args: never[]) => unknown> = Parameters<T>[0] & {
  recipientXmtpAddress: string | null | undefined
}

export class RequestBroadcaster {
  constructor(private readonly xmtp: IXmtpSender) {}

  async announce(input: AnnounceRequestInput): Promise<BroadcastStatus> {
    return this.send(input.recipientXmtpAddress, () => {
      const args: WithPotName<Parameters<typeof buildPaymentRequest>[0]> = {
        requestId: input.requestId,
        requesterTag: input.requesterTag,
        amountAtomic: input.amountAtomic,
        token: input.token,
        networkId: input.networkId,
        note: input.note,
        link: input.link,
        invite: input.invite,
        potMode: input.potMode,
        potKind: input.potKind,
        potName: input.potName,
        expiresAt: input.expiresAt,
      }
      return buildPaymentRequest(args)
    })
  }

  async signalDeclined(input: SignalDeclinedInput): Promise<BroadcastStatus> {
    return this.send(input.recipientXmtpAddress, () =>
      buildPaymentRequestDeclined({
        requestId: input.requestId,
        networkId: input.networkId,
      }),
    )
  }

  async signalAccepted(input: SignalAcceptedInput): Promise<BroadcastStatus> {
    return this.send(input.recipientXmtpAddress, () =>
      buildPaymentRequestAccepted({
        requestId: input.requestId,
        networkId: input.networkId,
        signingPubkey: input.signingPubkey,
        joinerTag: input.joinerTag,
        joinerL2Address: input.joinerL2Address,
        potKind: input.potKind,
      }),
    )
  }

  async broadcastPotSignature(input: BroadcastPotSignatureInput): Promise<BroadcastStatus> {
    return this.send(input.recipientXmtpAddress, () => {
      const args: WithPotName<Parameters<typeof buildPotSignature>[0]> = {
        potAddress: input.potAddress,
        networkId: input.networkId,
        proposalHash: input.proposalHash,
        proposal: input.proposal,
        bundleId: input.bundleId,
        memberIndex: input.memberIndex,
        senderTag: input.senderTag,
        signature: input.signature,
        potKind: input.potKind,
        potName: input.potName,
      }
      return buildPotSignature(args)
    })
  }

  async broadcastPotJoin(input: BroadcastPotJoinInput): Promise<BroadcastStatus> {
    return this.send(input.recipientXmtpAddress, () =>
      buildPotJoin({
        potAddress: input.potAddress,
        networkId: input.networkId,
        memberIndex: input.memberIndex,
        member: input.member,
        l1Account: input.l1Account,
        senderTag: input.senderTag,
        signature: input.signature,
        ...(input.payoutTicket && { payoutTicket: input.payoutTicket }),
      }),
    )
  }

  async broadcastPotPayoutTicket(
    input: PotSavingsBroadcast<typeof buildPotPayoutTicket>,
  ): Promise<BroadcastStatus> {
    const { recipientXmtpAddress, ...args } = input
    return this.send(recipientXmtpAddress, () => buildPotPayoutTicket(args))
  }

  async broadcastPotAddress(
    input: PotSavingsBroadcast<typeof buildPotAddress>,
  ): Promise<BroadcastStatus> {
    const { recipientXmtpAddress, ...args } = input
    return this.send(recipientXmtpAddress, () => buildPotAddress(args))
  }

  async broadcastPotPaid(
    input: PotSavingsBroadcast<typeof buildPotPaid>,
  ): Promise<BroadcastStatus> {
    const { recipientXmtpAddress, ...args } = input
    return this.send(recipientXmtpAddress, () => buildPotPaid(args))
  }

  /**
   * Shared pipeline: reachability check → build (may throw on malformed input)
   * → send. The `build` thunk is deferred so a builder throw surfaces as
   * `failed`, not an escaping exception.
   */
  private async send(
    recipientXmtpAddress: string | null | undefined,
    build: () => Parameters<IXmtpSender["sendRequest"]>[1],
  ): Promise<BroadcastStatus> {
    const recipient = (recipientXmtpAddress ?? "").trim()
    if (recipient.length === 0) {
      return { status: "skipped", reason: "no-xmtp-address" }
    }

    let reachability: Record<string, boolean>
    try {
      reachability = await this.xmtp.canMessage([recipient])
    } catch (cause) {
      return failedFrom(cause)
    }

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
  const reason = cause instanceof Error ? cause.message : String(cause)
  return { status: "failed", reason, cause }
}
