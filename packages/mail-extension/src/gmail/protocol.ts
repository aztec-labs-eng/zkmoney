/** What the service worker asks a Gmail tab for. Both sides import this file. */

import type { SessionFailure } from "./session"

export interface MessageRef {
  /** `msg-f:1809…`. What `permmsgid` takes. */
  id: string
  /** Gmail's own thread id, or "" where the DOM did not carry one. */
  threadId: string
}

export type TabRequest =
  /** The messages the open thread or list is showing. Identifiers only, never content. */
  | { type: "GMAIL_MESSAGES" }
  /** One message's delivered bytes, base64. Extension messaging is JSON; Uint8Array is not. */
  | { type: "GMAIL_RAW"; id: string }

export type TabResponse<T> =
  | { ok: true; data: T }
  | { ok: false; failure: SessionFailure; error: string }

export interface TabResponses {
  GMAIL_MESSAGES: MessageRef[]
  GMAIL_RAW: string
}
