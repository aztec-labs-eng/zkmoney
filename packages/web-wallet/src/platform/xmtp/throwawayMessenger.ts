import { Client, LogLevel, type ClientOptions } from "@xmtp/browser-sdk"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { WalletError } from "@obsidion/core/errors"
import type { IXmtpSender } from "@obsidion/front-core"
import { webPaymentRequestCodec, webXmtpCodecs } from "./codecs"
import { canMessageOn, eoaXmtpSigner, sendEncoded, type WebXmtpEnv } from "./WebXmtpClient"

export async function openThrowawayMessenger(
  env: WebXmtpEnv,
): Promise<IXmtpSender & { close(): void }> {
  const { signer } = eoaXmtpSigner(privateKeyToAccount(generatePrivateKey()))
  const options = {
    env,
    dbPath: null,
    disableDeviceSync: true,
    codecs: webXmtpCodecs,
    loggingLevel: LogLevel.Off,
  } as unknown as ClientOptions
  const client = await Client.create(signer, options).catch((cause: unknown) => {
    throw new WalletError("messaging.failed", "throwaway messaging client", { cause })
  })
  return {
    canMessage: (addresses) => canMessageOn(client, addresses),
    sendRequest: (peerAddress, content) =>
      sendEncoded(client, peerAddress, webPaymentRequestCodec, content),
    close: () => client.close(),
  }
}
