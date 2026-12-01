/**
 * A messaging client under a fresh key nobody keeps, so a payer with no account can tell a split's
 * requester how they paid. The key lives only in this client and its database only in memory, so
 * closing it leaves nothing of the identity on the device. The platform loads this module on the
 * first report.
 */
import { Client, LogLevel, type ClientOptions } from "@xmtp/browser-sdk"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { WalletError } from "@obsidion/core/errors"
import type { IXmtpSender } from "@obsidion/front-core"
import { webPaymentRequestCodec, webXmtpCodecs } from "./codecs"
import { canMessageOn, eoaXmtpSigner, sendEncoded, type WebXmtpEnv } from "./WebXmtpClient"

/** Registers a fresh identity on `env` and returns its sender; `close` ends the identity. */
export async function openThrowawayMessenger(
  env: WebXmtpEnv,
): Promise<IXmtpSender & { close(): void }> {
  const { signer } = eoaXmtpSigner(privateKeyToAccount(generatePrivateKey()))
  const options = {
    env,
    // No database: the identity sends a report and goes.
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
