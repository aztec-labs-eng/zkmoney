import { AztecPaymentRequestCodec, ConnectBackCodec } from "@obsidion/sdk"

export const webConnectBackCodec: Readonly<ConnectBackCodec> = new ConnectBackCodec()
export const webPaymentRequestCodec: Readonly<AztecPaymentRequestCodec> =
  new AztecPaymentRequestCodec()

export const webXmtpCodecs = [webConnectBackCodec, webPaymentRequestCodec]
