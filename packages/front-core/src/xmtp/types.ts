/**
 * Public type surface for the XMTP transfer broadcaster.
 *
 * Lives in `@obsidion/front-core` so that the orchestration logic — "given
 * a recipient `xmtpAddress` and a successful `sendToken` result, build the
 * codec content and ship it through an XMTP sender" — can be unit-tested
 * without a React Native, XMTP, or PXE runtime.
 *
 * The mobile workspace supplies an `IXmtpSender` implementation that
 * forwards to `XmtpClientManager`; web or other environments can supply
 * their own.
 */

import type {
  AztecPaymentRequestContent,
  AztecSendTransferContent,
  TokenTransferEventMessage,
} from "@obsidion/sdk"

/**
 * Minimal interface the broadcaster needs from an XMTP transport.
 *
 * Mirrors the public surface of
 * `wallet-mobile/src/backend/xmtp/XmtpClientManager` so the mobile
 * adapter is a trivial forwarder. Implementations should:
 *   - Resolve `canMessage` against the underlying XMTP network and return
 *     a lower-cased-address-keyed `Record<string, boolean>` (matches the
 *     XMTP RN SDK's existing shape).
 *   - Throw if the underlying client is not initialized or if the network
 *     call fails. The broadcaster catches and maps to a `failed` status —
 *     it never lets a throw escape.
 */
export interface IXmtpSender {
  canMessage(addresses: string[]): Promise<Record<string, boolean>>
  sendTransfer(
    peerAddress: string,
    content: AztecSendTransferContent,
  ): Promise<string>
  /**
   * Send a payment-request lifecycle message (announce / fulfilled / declined).
   * Same transport contract as `sendTransfer` — resolves to the XMTP message
   * id, throws if the client isn't ready or the network call fails.
   */
  sendRequest(
    peerAddress: string,
    content: AztecPaymentRequestContent,
  ): Promise<string>
}

/**
 * Inputs to `TransferBroadcaster.broadcast`. Mirrors the shape needed to
 * build an `AztecSendTransferContent` plus the recipient routing info.
 */
export interface BroadcastInput {
  /**
   * Recipient's XMTP address as resolved from the ens-gateway tag
   * lookup. `null` / `undefined` / `""` means the recipient has no
   * XMTP binding; the broadcaster will skip with reason
   * `"no-xmtp-address"` without calling the adapter.
   */
  recipientXmtpAddress: string | null | undefined

  /** Normalized Aztec tag of the sender (e.g. `"alice"`). */
  senderTag: string

  /** The token's on-chain address (hex) and UI metadata. */
  token: {
    address: string
    symbol?: string
    decimals: number
  }

  /**
   * Amount in the token's smallest units. Stringified or bigint, coerced
   * to string on the wire to avoid JSON precision loss.
   */
  amountAtomic: string | bigint

  /**
   * Identifier for the Aztec network the transfer happened on — e.g.
   * `"aztec-sandbox"`, `"aztec-testnet"`.
   */
  networkId: string

  /** Optional short memo, ≤500 chars per the content-type schema. */
  memo?: string

  /**
   * Optional encrypted offchain transfer event produced by
   * `TokenService.sendToken(...).transferEventMessage`. When present, the
   * recipient can hydrate it and feed it to
   * `consumeTransferEventAndVerifyClaims`.
   */
  transferEventMessage?: TokenTransferEventMessage
}

/** Why the broadcaster declined to call the adapter at all. */
export type BroadcastSkipReason =
  /** Caller did not resolve an XMTP address for the recipient. */
  | "no-xmtp-address"
  /** Adapter's `canMessage` returned `false` for the recipient. */
  | "recipient-not-reachable"

/**
 * Result of a `broadcast` call. The broadcaster never throws — every error
 * surface flows through `failed`. `"client-not-ready"` is intentionally
 * not a skip reason: it surfaces as `failed`, so callers can distinguish
 * "we couldn't check reachability" from "we checked and got `false`".
 */
export type BroadcastStatus =
  | { status: "sent"; messageId: string }
  | { status: "skipped"; reason: BroadcastSkipReason }
  | { status: "failed"; reason: string; cause?: unknown }
