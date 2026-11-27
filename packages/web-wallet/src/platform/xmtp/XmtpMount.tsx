/**
 * XmtpMount — side-effect-only component mounted inside WalletGate (unlocked wallet only). Builds
 * the account's XMTP client (front-core's `openXmtpClient`) once the first balance is read, with
 * the account's inbox over it, and closes it on lock or sign-out. A catch-up drain runs on each
 * build. An unsupported browser builds nothing and only publishes the shared UI state.
 */

import { useEffect } from "react"
import {
  openXmtpClient,
  xmtpState,
  type After,
  type Contacts,
  type Session,
  type XmtpClientHandle,
  type XmtpCursors,
  type XmtpInbox,
} from "@obsidion/front-core"
import { useAfter, useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"
import { startInbox } from "@obsidion/wallet-features/flows/contacts/inbox"
import { WebXmtpClient, messagingCapability } from "@obsidion/front-core/opfs"
import { setXmtpInboxState, setXmtpSender, setXmtpUiState } from "./xmtpState"

/** The account's stores the inbox reads; a visitor's session has none. */
interface AccountStores {
  requests: Session["requests"]
  contacts: Contacts
  xmtpCursors: XmtpCursors
  xmtpInbox: XmtpInbox
}

/** Construct the client and start the account's inbox over it. */
async function createInboxClient(
  dbEncryptionKey: Uint8Array,
  signal: AbortSignal,
  networkId: string,
  {
    auth,
    device,
    identity,
    requests,
    contacts,
    xmtpCursors,
    xmtpInbox,
    page: { config, verifyTag, now },
  }: Pick<Session, "auth" | "device" | "identity" | "page"> & AccountStores,
): Promise<XmtpClientHandle> {
  const msk = await auth.getSecretKey()
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  if (!msk) throw new Error("wallet locked — cannot derive the XMTP identity")
  const client = await WebXmtpClient.create({
    msk,
    dbEncryptionKey,
    env: config.xmtpEnv,
    inbox: xmtpInbox,
    signal,
  })
  if (signal.aborted) {
    client.close()
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    throw new Error("xmtp client construction abandoned")
  }
  // Sends are usable the moment the client exists — don't hold them behind the inbox's catch-up
  // drain, which can run for a long time on a fresh installation.
  setXmtpSender(client)

  try {
    const inbox = await startInbox(client, signal, {
      networkId,
      identity,
      requests,
      contacts,
      xmtpCursors,
      // No history server on `local`.
      deviceSync: config.xmtpEnv !== "local",
      verifyTag,
      allowNonContactRequests: () => device.get().allowNonContactRequests,
      onState: setXmtpInboxState,
      now,
    })
    return {
      close: () => {
        setXmtpSender(null)
        inbox.close()
      },
    }
  } catch (err) {
    setXmtpSender(null)
    client.close()
    throw err
  }
}

/** The client is a large WASM, a database and a network sync. */
const AFTER: After = { firstBalance: true }
export function XmtpMount(): null {
  const session = useSession()
  const ready = useAfter(session.milestones, AFTER)
  const networkId = useStore(session.page.networkId)
  // eslint-disable-next-line local/effect-hook -- ZKM-1945
  useEffect(() => {
    if (messagingCapability() !== "ok") {
      setXmtpUiState("unsupported")
      return () => setXmtpUiState("off")
    }
    const { contacts, xmtpCursors, xmtpInbox } = session
    if (!ready || !networkId || !contacts || !xmtpCursors || !xmtpInbox) return
    const client = openXmtpClient<XmtpClientHandle>({
      deriveDbKey: () => session.auth.getDerivedKey("xmtp-store"),
      createClient: (key, signal) =>
        createInboxClient(key, signal, networkId, {
          ...session,
          contacts,
          xmtpCursors,
          xmtpInbox,
        }),
    })
    const publish = () => setXmtpUiState(xmtpState(client.get(), true))
    const off = client.subscribe(publish)
    publish()
    return () => {
      off()
      client.close()
      setXmtpUiState("off")
    }
  }, [ready, networkId, session])
  return null
}
