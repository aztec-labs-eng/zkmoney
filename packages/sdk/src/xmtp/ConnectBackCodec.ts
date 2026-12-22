import { ContentTypeId } from "@xmtp/content-type-primitives"
import type { ContentCodec, EncodedContent } from "@xmtp/content-type-primitives"

import { ConnectBackContentSchema, CodecDecodeError, type ConnectBackContent } from "./types.js"

export const ConnectBackContentTypeId = new ContentTypeId({
  authorityId: "obsidion.xyz",
  typeId: "connect-back",
  versionMajor: 1,
  versionMinor: 0,
})

export class ConnectBackCodec implements ContentCodec<ConnectBackContent> {
  readonly contentType = ConnectBackContentTypeId

  encode(content: ConnectBackContent): EncodedContent {
    const parsed = ConnectBackContentSchema.parse(content)
    const json = JSON.stringify(parsed)
    const bytes = new TextEncoder().encode(json)
    return {
      type: this.contentType,
      parameters: {},
      content: bytes,
      fallback: this.fallback(parsed),
    }
  }

  decode(encoded: EncodedContent): ConnectBackContent {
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

    const result = ConnectBackContentSchema.safeParse(parsedJson)
    if (!result.success) {
      throw new CodecDecodeError(
        `Payload did not match ConnectBackContent schema: ${result.error.message}`,
        result.error,
      )
    }
    return result.data
  }

  fallback(_content: ConnectBackContent): string {
    return "Connected on zk.money"
  }

  shouldPush = (_content: ConnectBackContent): boolean => true
}
