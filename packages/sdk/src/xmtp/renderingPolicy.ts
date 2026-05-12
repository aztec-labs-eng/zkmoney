/**
 * Rendering policy for XMTP messages in the Contact Payment History view.
 *
 * Pure mapping from `(decoded content, optional verification result)` to
 * a `RenderedItem` to surface, or `null` to silently drop.
 *
 * Text messages always render. Unknown content types always drop.
 * Send-transfer metadata renders only when verified; unverified silently
 * drops — hide-by-default per R11 of the brainstorm doc. Outgoing
 * send-transfer metadata renders optimistically on the sender's own
 * device (R12).
 */

import type { AztecSendTransferContent } from "./types.js"
import type { VerificationResult } from "./verifier.js"

export type RenderedItem =
  | {
      kind: "payment-metadata"
      content: AztecSendTransferContent
      direction: "incoming" | "outgoing"
      timestamp: number
      messageId: string
    }
  | {
      kind: "text"
      body: string
      direction: "incoming" | "outgoing"
      timestamp: number
      messageId: string
    }

export interface IncomingPaymentMetadataInput {
  kind: "payment-metadata"
  content: AztecSendTransferContent
  direction: "incoming" | "outgoing"
  verification: VerificationResult
  timestamp: number
  messageId: string
}

export interface IncomingTextInput {
  kind: "text"
  body: string
  direction: "incoming" | "outgoing"
  timestamp: number
  messageId: string
}

export interface IncomingUnknownInput {
  kind: "unknown"
  contentTypeId?: string
  fallbackText?: string
  direction: "incoming" | "outgoing"
  timestamp: number
  messageId: string
}

export type PolicyInput =
  | IncomingPaymentMetadataInput
  | IncomingTextInput
  | IncomingUnknownInput

export function applyRenderingPolicy(input: PolicyInput): RenderedItem | null {
  switch (input.kind) {
    case "text":
      return {
        kind: "text",
        body: input.body,
        direction: input.direction,
        timestamp: input.timestamp,
        messageId: input.messageId,
      }

    case "payment-metadata": {
      // R12 — sender renders outgoing metadata optimistically.
      if (input.direction === "outgoing") {
        return {
          kind: "payment-metadata",
          content: input.content,
          direction: "outgoing",
          timestamp: input.timestamp,
          messageId: input.messageId,
        }
      }
      // R10/R11 — recipient only renders verified incoming metadata.
      if (input.verification.status !== "verified") {
        return null
      }
      return {
        kind: "payment-metadata",
        content: input.content,
        direction: "incoming",
        timestamp: input.timestamp,
        messageId: input.messageId,
      }
    }

    case "unknown":
      // Unknown content types are always dropped.
      return null
  }
}
