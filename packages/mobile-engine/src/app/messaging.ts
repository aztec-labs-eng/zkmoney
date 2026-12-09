// The account's XMTP client, as the web wallet builds it: wallet-features' messaging over the web
// view's browser client, which front-core's `./opfs` holds for both fronts.
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import { LOCAL_CONFIG_DEFAULTS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { deriveKeyFromSecret } from "@obsidion/front-core/headless"
import {
  messagingCapability,
  WebXmtpClient,
  type WebXmtpClientOptions,
  type WebXmtpEnv,
} from "@obsidion/front-core/opfs"
import type { MessagingPort } from "@obsidion/wallet-features/flows/contacts/inbox"

export interface PageMessagingDeps {
  /** The XMTP network the config profile names. */
  env: WebXmtpEnv
  /** The page's clock, which the client's waits between attempts read. */
  clock: WebXmtpClientOptions["clock"]
  /** The account's secret, which the client's identity and database key derive from. */
  secretKey(): Promise<Fr | undefined>
}

/** What the page supplies to run the account's client: the web view's browser client. */
export function pageMessaging({ env, clock, secretKey }: PageMessagingDeps): MessagingPort {
  const msk = async () => {
    const key = await secretKey()
    if (!key) throw new WalletError("invariant", "the account holds no secret key")
    return key
  }
  return {
    supported: messagingCapability() === "ok",
    deriveDbKey: async () => deriveKeyFromSecret(await msk(), "xmtp-store"),
    createClient: async (dbEncryptionKey, inbox, signal) =>
      WebXmtpClient.create({ msk: await msk(), dbEncryptionKey, env, inbox, clock, signal }),
    // No history server on `local`.
    deviceSync: env !== "local",
    // ponytail: the app has no Settings toggle for requests from people who aren't contacts, so it
    // keeps the web wallet's default.
    allowNonContactRequests: () => LOCAL_CONFIG_DEFAULTS.allowNonContactRequests,
  }
}
