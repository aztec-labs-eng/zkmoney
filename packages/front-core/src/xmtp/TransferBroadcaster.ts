/**
 * Orchestrator that bolts onto a successful `TokenService.sendToken` call
 * and broadcasts the resulting `AztecSendTransferContent` over XMTP to the
 * recipient's address (already resolved from their tag).
 *
 * Single entry point: `broadcast(input)`. Never throws — every failure
 * surface returns a discriminated `BroadcastStatus` so callers can pick
 * their own UI policy. No retry, no persistence, no dedup; the on-chain
 * event remains the source of truth and the recipient's PXE scan will
 * still pick it up if XMTP misses.
 *
 * Depends only on `@obsidion/sdk`'s pure builder + the injected
 * `IXmtpSender` adapter — no React Native, no XMTP SDK, no PXE imports
 * here. The mobile workspace supplies the real adapter; tests use a
 * hand-rolled fake.
 */

import { buildAztecSendTransfer } from "@obsidion/sdk"

import type {
  BroadcastInput,
  BroadcastStatus,
  IXmtpSender,
} from "./types.js"

export class TransferBroadcaster {
  constructor(private readonly xmtp: IXmtpSender) {}

  async broadcast(input: BroadcastInput): Promise<BroadcastStatus> {
    const recipient = (input.recipientXmtpAddress ?? "").trim()
    if (recipient.length === 0) {
      return { status: "skipped", reason: "no-xmtp-address" }
    }

    // canMessage may throw if the XMTP client isn't initialized or the
    // network is down. We treat that as `failed`, not `skipped`, so a
    // caller can tell "we couldn't check" apart from "we checked and got
    // false".
    let reachability: Record<string, boolean>
    try {
      reachability = await this.xmtp.canMessage([recipient])
    } catch (cause) {
      return failedFrom(cause)
    }

    if (!isReachable(reachability, recipient)) {
      return { status: "skipped", reason: "recipient-not-reachable" }
    }

    // Build the codec content. The builder validates the shape against the
    // schema and throws on malformed input; the broadcaster catches and
    // surfaces it through `failed` rather than letting it escape.
    let content
    try {
      content = buildAztecSendTransfer({
        senderTag: input.senderTag,
        token: input.token,
        amountAtomic: input.amountAtomic,
        networkId: input.networkId,
        memo: input.memo,
        offchainEvent: input.transferEventMessage,
      })
    } catch (cause) {
      return failedFrom(cause)
    }

    try {
      const messageId = await this.xmtp.sendTransfer(recipient, content)
      return { status: "sent", messageId }
    } catch (cause) {
      return failedFrom(cause)
    }
  }
}

/**
 * Look up reachability for an address. The XMTP RN SDK's `canMessage`
 * returns the map keyed by lowercased address; we also fall back to
 * checking the exact key the caller used so adapters that don't
 * lower-case still work.
 */
function isReachable(map: Record<string, boolean>, address: string): boolean {
  return map[address.toLowerCase()] === true || map[address] === true
}

function failedFrom(cause: unknown): BroadcastStatus {
  const reason = cause instanceof Error ? cause.message : String(cause)
  return { status: "failed", reason, cause }
}
