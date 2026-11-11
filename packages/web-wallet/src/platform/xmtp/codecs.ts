import { AztecPaymentRequestCodec, ConnectBackCodec, DeviceLinkCodec } from "@obsidion/sdk"

/**
 * browser-sdk v7's codec interface is the registry-free content-type-primitives shape
 * (`{contentType, encode(content), decode(content), fallback, shouldPush}`) the shared @obsidion/sdk
 * codecs already implement, so they register as-is; the `Client.create`/`build` call site casts
 * across the primitives-v2 vs wasm-bindings nominal types (structurally identical).
 */
export const webConnectBackCodec: Readonly<ConnectBackCodec> = new ConnectBackCodec()
export const webPaymentRequestCodec: Readonly<AztecPaymentRequestCodec> =
  new AztecPaymentRequestCodec()

export const webDeviceLinkCodec: Readonly<DeviceLinkCodec> = new DeviceLinkCodec()

/** Every codec the web client registers: connect-backs, payment requests and device links. */
export const webXmtpCodecs = [webConnectBackCodec, webPaymentRequestCodec, webDeviceLinkCodec]
