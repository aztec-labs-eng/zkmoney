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
  ConnectBackCodec as ConnectBackPrimitivesCodec,
  type ConnectBackContent,
  AztecPaymentRequestCodec as PaymentRequestPrimitivesCodec,
  type AztecPaymentRequestContent,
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

const connectBackPrimitivesCodec = new ConnectBackPrimitivesCodec()

/**
 * Adapter for the connect-back content type (`obsidion.xyz/connect-back:1.0`),
 * mirroring `aztecSendTransferCodec`. Same primitives → RN-SDK shape pass-through.
 */
export const connectBackCodec: JSContentCodec<ConnectBackContent> = {
  contentType: connectBackPrimitivesCodec.contentType as unknown as JSContentCodec<ConnectBackContent>["contentType"],
  encode(content) {
    return connectBackPrimitivesCodec.encode(content) as unknown as ReturnType<
      JSContentCodec<ConnectBackContent>["encode"]
    >
  },
  decode(encoded) {
    return connectBackPrimitivesCodec.decode(
      encoded as unknown as Parameters<ConnectBackPrimitivesCodec["decode"]>[0],
    )
  },
  fallback(content) {
    return connectBackPrimitivesCodec.fallback(content)
  },
  shouldPush(content) {
    return connectBackPrimitivesCodec.shouldPush(content)
  },
}

const paymentRequestPrimitivesCodec = new PaymentRequestPrimitivesCodec()

/**
 * Adapter for the payment-request content type (`obsidion.xyz/payment-request:1.0`),
 * mirroring `connectBackCodec`. Same primitives → RN-SDK shape pass-through.
 */
export const paymentRequestCodec: JSContentCodec<AztecPaymentRequestContent> = {
  contentType: paymentRequestPrimitivesCodec.contentType as unknown as JSContentCodec<AztecPaymentRequestContent>["contentType"],
  encode(content) {
    return paymentRequestPrimitivesCodec.encode(content) as unknown as ReturnType<
      JSContentCodec<AztecPaymentRequestContent>["encode"]
    >
  },
  decode(encoded) {
    return paymentRequestPrimitivesCodec.decode(
      encoded as unknown as Parameters<PaymentRequestPrimitivesCodec["decode"]>[0],
    )
  },
  fallback(content) {
    return paymentRequestPrimitivesCodec.fallback(content)
  },
  shouldPush(content) {
    return paymentRequestPrimitivesCodec.shouldPush(content)
  },
}

/**
 * Array form for `Client.create(signer, { codecs: [...] })`.
 * Add more codecs here as we introduce them.
 *
 * Typed `JSContentCodec<any>[]` so it can hold multiple unrelated content
 * types. Kept mutable (no `as const`) because the XMTP SDK's
 * `ClientOptions.codecs` is typed as a mutable array — passing a readonly tuple
 * widens to a type that doesn't satisfy `ContentCodec<any>[]`.
 */
export const xmtpCodecs: JSContentCodec<any>[] = [
  aztecSendTransferCodec,
  connectBackCodec,
  paymentRequestCodec,
]
