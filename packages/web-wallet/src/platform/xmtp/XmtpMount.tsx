/**
 * XmtpMount — side-effect-only component mounted inside WalletGate (unlocked wallet only). Runs the
 * resilient KTD-3 lifecycle: capability gate, visibility-scoped `xmtp-client` Web Lock, and — as
 * leader — the account's inbox (`./inbox`) over the client it builds. A catch-up drain runs on
 * every leader acquisition (unlock / tab promotion). Non-leader / unsupported tabs render nothing
 * and only publish the shared UI state.
 */

import { useEffect } from "react"
import type { After, Contacts, Session, XmtpCursors, XmtpInbox } from "@obsidion/front-core"
import { useAfter, useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"
import { startInbox } from "@obsidion/wallet-features/engine/contacts/inbox"
import { WebXmtpClient } from "./WebXmtpClient"
import {
  XmtpLifecycle,
  messagingCapability,
  setXmtpInboxState,
  setXmtpSender,
  setXmtpUiState,
  startForPage,
  type XmtpClientHandle,
} from "./xmtpLifecycle"

/** The account's stores the inbox reads; a visitor's session has none. */
interface AccountStores {
  requests: Session["requests"]
  contacts: Contacts
  xmtpCursors: XmtpCursors
  xmtpInbox: XmtpInbox
}

/** Construct the client and start the account's inbox over it; runs only as the lock leader. */
async function createLeaderClient(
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
    const lifecycle = new XmtpLifecycle({
      locks: navigator.locks,
      isVisible: () => document.visibilityState === "visible",
      onVisibilityChange: (listener) => {
        document.addEventListener("visibilitychange", listener)
        return () => document.removeEventListener("visibilitychange", listener)
      },
      deriveDbKey: () => session.auth.getDerivedKey("xmtp-store"),
      createClient: (key, signal) =>
        createLeaderClient(key, signal, networkId, {
          ...session,
          contacts,
          xmtpCursors,
          xmtpInbox,
        }),
      onState: setXmtpUiState,
      log: (message, ...args) => console.warn(message, ...args),
    })
    // The client's worker writes its OPFS database.
    return startForPage(lifecycle)
  }, [ready, networkId, session])
  return null
}
