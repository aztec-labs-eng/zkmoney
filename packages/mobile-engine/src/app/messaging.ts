// The account's XMTP client, as the web wallet runs it: front-core's client Service over the shared
// client, and wallet-features' inbox over the client. The client closes while the app is in the
// background.
import { LOCAL_CONFIG_DEFAULTS } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  derived,
  deriveKeyFromSecret,
  memoryStore,
  openXmtpClient,
  RequestBroadcaster,
  xmtpState,
  xmtpUnavailableCode,
  type PlatformMessaging,
  type ReadonlyStore,
  type Session,
  type XmtpState,
} from "@obsidion/front-core/headless"
import { messagingCapability, WebXmtpClient, type WebXmtpEnv } from "@obsidion/front-core/opfs"
import { startInboxClient } from "@obsidion/wallet-features/flows/contacts/inbox"
import { verifyTag } from "@obsidion/wallet-features/flows/contacts/registryResolution"

/** The page's messaging: the platform's sender, over the client of the account that is open. */
export interface PageMessaging extends PlatformMessaging {
  /**
   * Runs the account's client and its inbox while the app is in front, once the account's first
   * balance is read. The returned function stops both.
   */
  open(session: Session, networkId: string): () => void
}

export interface PageMessagingDeps {
  /** Whether the app is in front: the client runs only then. */
  visible: ReadonlyStore<boolean>
  /** The XMTP network the config profile names. */
  env: WebXmtpEnv
}

export function pageMessaging({ visible, env }: PageMessagingDeps): PageMessaging {
  const state = memoryStore<XmtpState>("off")
  let sender: WebXmtpClient | null = null
  return {
    broadcaster: () => (sender ? new RequestBroadcaster(sender) : null),
    unavailableCode: () => xmtpUnavailableCode(state.get()),
    open(session, networkId) {
      const { auth, contacts, identity, milestones, page, requests, xmtpCursors, xmtpInbox } =
        session
      if (!contacts || !xmtpCursors || !xmtpInbox)
        throw new WalletError("invariant", "the Session has no account")
      if (messagingCapability() !== "ok") {
        state.set("unsupported")
        return () => state.set("off")
      }
      const secretKey = async () => {
        const msk = await auth.getSecretKey()
        if (!msk) throw new WalletError("invariant", "the account holds no secret key")
        return msk
      }
      // The client is a large WASM, a database and a network sync, as the web wallet's waits.
      const balanceRead = memoryStore(false)
      const on = derived([balanceRead.readonly, visible], (read, front) => read && front)
      const client = openXmtpClient({
        when: on,
        deriveDbKey: async () => deriveKeyFromSecret(await secretKey(), "xmtp-store"),
        createClient: async (dbEncryptionKey, signal) =>
          startInboxClient(
            async () =>
              WebXmtpClient.create({
                msk: await secretKey(),
                dbEncryptionKey,
                env,
                inbox: xmtpInbox,
                signal,
              }),
            signal,
            {
              networkId,
              identity,
              requests,
              contacts,
              xmtpCursors,
              // No history server on `local`.
              deviceSync: env !== "local",
              verifyTag: (tag) => verifyTag(page, tag),
              // ponytail: the app has no Settings toggle for requests from people who aren't
              // contacts, so it keeps the web wallet's default.
              allowNonContactRequests: () => LOCAL_CONFIG_DEFAULTS.allowNonContactRequests,
              onState: () => {},
              now: page.now,
              onSender: (next) => (sender = next),
            },
          ),
      })
      const publish = () => state.set(xmtpState(client.get(), on.get()))
      const offs = [client.subscribe(publish), on.subscribe(publish)]
      publish()
      const closed = new AbortController()
      void milestones.after({ firstBalance: true }, closed.signal).then((ready) => {
        if (ready) balanceRead.set(true)
      })
      return () => {
        closed.abort()
        for (const off of offs) off()
        client.close()
        state.set("off")
      }
    },
  }
}
