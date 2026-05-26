/**
 * Custom XMTP content type carrying Aztec send-transfer metadata.
 *
 * Receiving clients verify the claim against their local PXE state by
 * calling `TokenService.verifyTransferClaims` — the corresponding
 * `TransferEvent` is delivered via `MessageDelivery.ONCHAIN_UNCONSTRAINED`
 * and surfaced through normal block sync, so no offchain envelope is
 * required. Unverified payloads are hidden by the rendering policy.
 *
 * Payload encoding: UTF-8 JSON (easy to log, small dep footprint). Bumped to
 * binary msgpack later if payload size becomes a concern.
 */

import { ContentTypeId } from "@xmtp/content-type-primitives"
import type {
  ContentCodec,
  EncodedContent,
} from "@xmtp/content-type-primitives"

import {
  AztecSendTransferContentSchema,
  CodecDecodeError,
  type AztecSendTransferContent,
} from "./types.js"

/**
 * Content type identifier for Aztec send transfers.
 * Rendered as `"obsidion.xyz/aztec-send-transfer:2.0"` by the XMTP SDK.
 *
 * Bumped from 1.1 to 2.0 when the wire shape changed from "offchain
 * envelope ciphertext" delivery (`MessageDelivery.OFFCHAIN` token
 * events) to "txHash references the on-chain encrypted log"
 * (`MessageDelivery.ONCHAIN_UNCONSTRAINED`). XMTP dispatches by
 * content-type id, so 1.1 messages do not reach the 2.0 codec.
 */
export const AztecSendTransferContentTypeId = new ContentTypeId({
  authorityId: "obsidion.xyz",
  typeId: "aztec-send-transfer",
  versionMajor: 2,
  versionMinor: 0,
})

/**
 * Codec for `AztecSendTransferContent`. Implements XMTP's `ContentCodec`
 * interface so it can be registered with `Client.create({ codecs: [...] })`
 * in any XMTP SDK (browser / node / react-native).
 */
export class AztecSendTransferCodec implements ContentCodec<AztecSendTransferContent> {
  readonly contentType = AztecSendTransferContentTypeId

  encode(content: AztecSendTransferContent): EncodedContent {
    // Validate on encode so a malformed payload surfaces at send time, not on
    // the recipient after network delivery.
    const parsed = AztecSendTransferContentSchema.parse(content)
    const json = JSON.stringify(parsed)
    const bytes = new TextEncoder().encode(json)
    return {
      type: this.contentType,
      parameters: {},
      content: bytes,
      fallback: this.fallback(parsed),
    }
  }

  decode(encoded: EncodedContent): AztecSendTransferContent {
    let rawText: string
    try {
      rawText = new TextDecoder().decode(encoded.content)
    } catch (cause) {
      throw new CodecDecodeError("Failed to decode UTF-8 payload bytes", cause)
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(rawText)
    } catch (cause) {
      throw new CodecDecodeError("Failed to parse payload as JSON", cause)
    }

    const result = AztecSendTransferContentSchema.safeParse(parsedJson)
    if (!result.success) {
      throw new CodecDecodeError(
        `Payload did not match AztecSendTransferContent schema: ${result.error.message}`,
        result.error,
      )
    }
    return result.data
  }

  /**
   * Human-readable text shown by any XMTP client that doesn't have this codec
   * registered. Must be non-empty per XMTP convention. Kept deliberately
   * short (no memo, no sender identity) to avoid leaking information to
   * non-Obsidion clients.
   */
  fallback(content: AztecSendTransferContent): string {
    const symbol = content.tokenSymbol ?? "tokens"
    return `Sent ${formatAmount(content.amount, content.decimals)} ${symbol} on Aztec`
  }

  /** Trigger push delivery at notification-server level when push is wired up. */
  shouldPush = (_content: AztecSendTransferContent): boolean => true
}

/**
 * Format a raw integer amount + decimals for display in the fallback text.
 * Uses a plain `BigInt` so we don't depend on viem's formatting helpers here.
 * This is lossy only when decimals exceed 36, which the schema already rejects.
 */
function formatAmount(amount: string, decimals: number): string {
  if (decimals === 0) return amount

  const isNeg = amount.startsWith("-")
  const raw = isNeg ? amount.slice(1) : amount
  const padded = raw.padStart(decimals + 1, "0")
  const whole = padded.slice(0, padded.length - decimals)
  const frac = padded.slice(padded.length - decimals).replace(/0+$/, "")

  const display = frac.length > 0 ? `${whole}.${frac}` : whole
  return isNeg ? `-${display}` : display
}
