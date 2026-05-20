/**
 * Adapter from `@obsidion/sdk`'s `AztecSendTransferCodec` (implemented against
 * `@xmtp/content-type-primitives`) to `@xmtp/react-native-sdk`'s
 * `JSContentCodec<T>` shape.
 *
 * The two interfaces are structurally close — both produce `EncodedContent`
 * backed by the same `@xmtp/proto` layout — but differ in:
 *   - argument count on encode/decode (the primitives flavour takes a codec
 *     registry, RN SDK passes only the content/encoded argument)
 *   - nominal types (`ContentTypeId` as class vs proto type) that resolve to
 *     the same wire format
 *
 * This adapter is a thin pass-through with the RN SDK-shaped signatures.
 */

import type { JSContentCodec } from "@xmtp/react-native-sdk"

import {
  AztecSendTransferCodec as PrimitivesCodec,
  type AztecSendTransferContent,
} from "@obsidion/sdk"

const primitivesCodec = new PrimitivesCodec()

export const aztecSendTransferCodec: JSContentCodec<AztecSendTransferContent> = {
  contentType: primitivesCodec.contentType as unknown as JSContentCodec<AztecSendTransferContent>["contentType"],
  encode(content) {
    return primitivesCodec.encode(content) as unknown as ReturnType<
      JSContentCodec<AztecSendTransferContent>["encode"]
    >
  },
  decode(encoded) {
    return primitivesCodec.decode(
      encoded as unknown as Parameters<PrimitivesCodec["decode"]>[0],
    )
  },
  fallback(content) {
    return primitivesCodec.fallback(content)
  },
  shouldPush(content) {
    return primitivesCodec.shouldPush(content)
  },
}

/**
 * Array form for `Client.create(signer, { codecs: [...] })`.
 * Add more codecs here as we introduce them.
 *
 * Kept mutable (no `as const`) because the XMTP SDK's `ClientOptions.codecs`
 * is typed as a mutable array — passing a readonly tuple widens to a type
 * that doesn't satisfy `ContentCodec<any>[]`.
 */
export const xmtpCodecs: JSContentCodec<AztecSendTransferContent>[] = [
  aztecSendTransferCodec,
]
