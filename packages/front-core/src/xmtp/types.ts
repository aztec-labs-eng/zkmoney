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

import type { AztecPaymentRequestContent } from "@obsidion/sdk"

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
  /**
   * Send a payment-request lifecycle message (announce / declined). Resolves to the XMTP message
   * id, throws if the client isn't ready or the network call fails.
   */
  sendRequest(peerAddress: string, content: AztecPaymentRequestContent): Promise<string>
}

// ── Inbox client port ───────────────────────────────────────────────────────
//
// Platform-neutral surface the inbox driver (`inboxDriver.ts`) consumes from an
// XMTP client. Mobile's `XmtpClientManager` satisfies it structurally (RN SDK
// `Conversation` / `DecodedMessage` match the DTO shapes below); web supplies a
// browser-sdk adapter that normalizes at the boundary.

/**
 * Conversation handle as seen by the inbox driver. Opaque beyond these fields —
 * the driver only reads them and passes the handle back into the client port.
 */
export interface InboxConversation {
  id: string
  /** Stream messages carry a topic; the driver maps topic -> id via this. */
  topic?: string
  /** "allowed" | "unknown" | "denied". Missing / throwing is treated as unknown. */
  consentState?(): Promise<string>
}

/**
 * Decoded message DTO. `sentNs` may be a number (RN SDK) or bigint (browser
 * SDK, which exposes ns timestamps as bigint); the driver's cursor math is
 * bigint-safe either way.
 */
export interface InboxMessage {
  id: string
  sentNs: number | bigint
  contentTypeId: string
  content(): unknown
  topic?: string
}

/**
 * Client surface the inbox driver depends on. Mirrors mobile's
 * `XmtpClientManager` public methods.
 */
export interface XmtpClientManagerLike {
  isReady(): boolean
  readonly installationId: string | null
  listConversations(): Promise<InboxConversation[]>
  /** Network-sync the conversation, then return messages newer than `sentNs`. */
  messagesAfter(
    conversation: InboxConversation,
    sentNs: number | bigint,
    limit?: number,
  ): Promise<InboxMessage[]>
  /** Like `messagesAfter` but reads the local DB without a per-conversation sync. */
  messagesAfterLocal(
    conversation: InboxConversation,
    sentNs: number | bigint,
    limit?: number,
  ): Promise<InboxMessage[]>
  /** Network-sync only allowed+unknown conversations that have unread messages. */
  syncAllConversations(): Promise<{ numEligible: number; numSynced: number }>
  /** Resolve a conversation id (the cursor-map key) to a live handle, or undefined. */
  findConversation(id: string): Promise<InboxConversation | undefined>
  /** Subscribe to all incoming messages (allowed+unknown); returns a cancel handle. */
  subscribeAllMessages(
    onMessage: (message: InboxMessage) => void,
    onClose?: () => void,
  ): Promise<() => void>
  /**
   * Resolve the authenticated DM peer's XMTP (Ethereum-format) address. May
   * return null when the peer isn't resolvable. Used by the connect-back
   * dispatch branch to attribute the inbound handshake to a sender.
   */
  getDmPeerAddress(conversation: InboxConversation): Promise<string | null>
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
