
import { ContentTypeId } from "@xmtp/content-type-primitives"
import type {
  ContentCodec,
  EncodedContent,
} from "@xmtp/content-type-primitives"

import {
  AztecPaymentRequestContentSchema,
  CodecDecodeError,
  type AztecPaymentRequestContent,
} from "./types.js"

export const AztecPaymentRequestContentTypeId = new ContentTypeId({
  authorityId: "obsidion.xyz",
  typeId: "payment-request",
  versionMajor: 1,
  versionMinor: 0,
})

export class AztecPaymentRequestCodec implements ContentCodec<AztecPaymentRequestContent> {
  readonly contentType = AztecPaymentRequestContentTypeId

  encode(content: AztecPaymentRequestContent): EncodedContent {
    const parsed = AztecPaymentRequestContentSchema.parse(content)
    const json = JSON.stringify(parsed)
    const bytes = new TextEncoder().encode(json)
    return {
      type: this.contentType,
      parameters: {},
      content: bytes,
      fallback: this.fallback(parsed),
    }
  }

  decode(encoded: EncodedContent): AztecPaymentRequestContent {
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

    const result = AztecPaymentRequestContentSchema.safeParse(parsedJson)
    if (!result.success) {
      throw new CodecDecodeError(
        `Payload did not match AztecPaymentRequestContent schema: ${result.error.message}`,
        result.error,
      )
    }
    return result.data
  }

  fallback(content: AztecPaymentRequestContent): string {
    switch (content.kind) {
      case "request-declined":
        return "Request declined"
      case "request-paid-another-way":
        return "Paid another way"
      default:
        return "Payment request"
    }
  }

  shouldPush = (_content: AztecPaymentRequestContent): boolean => true
}
