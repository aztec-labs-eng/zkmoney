import { ContentTypeId } from "@xmtp/content-type-primitives"
import type { ContentCodec, EncodedContent } from "@xmtp/content-type-primitives"

import { CodecDecodeError, DeviceLinkContentSchema, type DeviceLinkContent } from "./types.js"

/** Rendered as `"obsidion.xyz/device-link:1.0"`. */
export const DeviceLinkContentTypeId = new ContentTypeId({
  authorityId: "obsidion.xyz",
  typeId: "device-link",
  versionMajor: 1,
  versionMinor: 0,
})

/** Codec for {@link DeviceLinkContent}: UTF-8 JSON, checked on both ends. */
export class DeviceLinkCodec implements ContentCodec<DeviceLinkContent> {
  readonly contentType = DeviceLinkContentTypeId

  encode(content: DeviceLinkContent): EncodedContent {
    const parsed = DeviceLinkContentSchema.parse(content)
    return {
      type: this.contentType,
      parameters: {},
      content: new TextEncoder().encode(JSON.stringify(parsed)),
      fallback: this.fallback(),
    }
  }

  decode(encoded: EncodedContent): DeviceLinkContent {
    let json: unknown
    try {
      json = JSON.parse(new TextDecoder().decode(encoded.content))
    } catch (cause) {
      throw new CodecDecodeError("Failed to parse payload as JSON", cause)
    }
    const result = DeviceLinkContentSchema.safeParse(json)
    if (!result.success) {
      throw new CodecDecodeError(`Payload did not match DeviceLinkContent: ${result.error.message}`)
    }
    return result.data
  }

  /** Carries no key material, so other clients learn nothing from it. */
  fallback(): string {
    return "Linking the zk.money keyboard"
  }

  shouldPush = (): boolean => false
}
