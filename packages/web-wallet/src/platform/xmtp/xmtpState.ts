/**
 * The web's messaging state: what its banner and screens read of the account's XMTP client
 * (front-core's `openXmtpClient`), and the client's live sender.
 */

import {
  RequestBroadcaster,
  XMTP_STATE_CODE,
  type IXmtpSender,
  memoryStore,
  type XmtpState,
} from "@obsidion/front-core"
import type { WebXmtpClient } from "@obsidion/front-core/opfs"
import words from "@obsidion/wallet-features/errorCatalog.copy"
import type { InboxState } from "@obsidion/wallet-features/flows/contacts/inbox"

export const XMTP_STATE_COPY: Partial<Record<XmtpState, string>> = {
  unsupported: words[XMTP_STATE_CODE.unsupported],
  error: words[XMTP_STATE_CODE.error],
}

// ── Shared UI state (banner + screens read this; the mount writes it) ────────

// eslint-disable-next-line no-restricted-syntax -- ZKM-1628
const uiState = memoryStore<XmtpState>("off")
export const getXmtpUiState = uiState.get
export const setXmtpUiState = uiState.set
export const subscribeXmtpUiState = uiState.subscribe

// ── Inbox catch-up state (KTD-10) ────────────────────────────────────────────
//
// "catching-up" from client construction until the first awaited full inbox drain after
// unlock completes; chat surfaces (U13) can show a catching-up treatment without blocking the UI.

// eslint-disable-next-line no-restricted-syntax -- ZKM-1628
const inboxState = memoryStore<InboxState>("idle")
export const getXmtpInboxState = inboxState.get
export const setXmtpInboxState = inboxState.set
export const subscribeXmtpInboxState = inboxState.subscribe

// ── Live sender ──────────────────────────────────────────────────────────────
//
// UI-initiated sends (request announce / decline signal) go through the client. Null while it is
// not built — callers treat that as "delivery unavailable" and keep their local write (delivery is
// best-effort).

/** The client's send surface: requests, plus the connect-back a /connect confirm sends. */
export type LiveXmtpSender = IXmtpSender & Pick<WebXmtpClient, "sendConnectBack">

// eslint-disable-next-line no-restricted-syntax -- ZKM-1628
let xmtpSender: LiveXmtpSender | null = null

export function setXmtpSender(next: LiveXmtpSender | null): void {
  xmtpSender = next
}

export function getXmtpSender(): LiveXmtpSender | null {
  return xmtpSender
}

/** A RequestBroadcaster over the live sender, or null while the client is not built. */
export function getRequestBroadcaster(): RequestBroadcaster | null {
  const sender = getXmtpSender()
  return sender ? new RequestBroadcaster(sender) : null
}
