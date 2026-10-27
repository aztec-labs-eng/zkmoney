/**
 * Custom XMTP content type that copies payment-request records between one account's own
 * installations. It travels only in the account's self-group, and receivers accept it only from
 * their own inbox. The rows are opaque here: front-core owns their shape and validates each one.
 *
 * Payload encoding: UTF-8 JSON (mirrors `ConnectBackCodec`).
 */

import { ContentTypeId } from "@xmtp/content-type-primitives"
import type { ContentCodec, EncodedContent } from "@xmtp/content-type-primitives"
import { z } from "zod"

import { CodecDecodeError } from "./types.js"

/** Rendered as `"obsidion.xyz/request-sync:1.0"` by the XMTP SDK. */
export const RequestSyncContentTypeId = new ContentTypeId({
  authorityId: "obsidion.xyz",
  typeId: "request-sync",
  versionMajor: 1,
  versionMinor: 0,
})

export const REQUEST_SYNC_VERSION = 1

/** Rows per message, so one message stays far below XMTP's size limit. */
export const REQUEST_SYNC_MAX_ROWS = 50

export const RequestSyncContentSchema = z.object({
  version: z.literal(REQUEST_SYNC_VERSION),
  requests: z.array(z.record(z.string(), z.unknown())).min(1).max(REQUEST_SYNC_MAX_ROWS),
})

export type RequestSyncContent = z.infer<typeof RequestSyncContentSchema>

export class RequestSyncCodec implements ContentCodec<RequestSyncContent> {
  readonly contentType = RequestSyncContentTypeId

  encode(content: RequestSyncContent): EncodedContent {
    const parsed = RequestSyncContentSchema.parse(content)
    return {
      type: this.contentType,
      parameters: {},
      content: new TextEncoder().encode(JSON.stringify(parsed)),
      fallback: this.fallback(),
    }
  }

  decode(encoded: EncodedContent): RequestSyncContent {
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(new TextDecoder().decode(encoded.content))
    } catch (cause) {
      throw new CodecDecodeError("Failed to parse payload as JSON", cause)
    }
    const result = RequestSyncContentSchema.safeParse(parsedJson)
    if (!result.success) {
      throw new CodecDecodeError(
        `Payload did not match RequestSyncContent schema: ${result.error.message}`,
        result.error,
      )
    }
    return result.data
  }

  fallback(): string {
    return "Payment request sync"
  }

  /** Housekeeping between the account's own devices: never a notification. */
  shouldPush = (_content: RequestSyncContent): boolean => false
}
