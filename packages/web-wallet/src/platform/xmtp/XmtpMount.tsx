/**
 * XmtpMount — side-effect-only component mounted inside WalletGate (unlocked wallet only). Runs the
 * KTD-3 lifecycle: capability gate, visibility-scoped `xmtp-client` Web Lock, and — as leader — the
 * stage-2 inbox: connect-back receive via the hoisted driver plus the pending connect-back outbox
 * flush. Non-leader / unsupported tabs render nothing and only publish the shared UI state.
 */

import { useEffect } from "react"
import {
  ConnectBackReceiver,
  ContactStorage,
  IssuedConnectStorage,
  PendingConnectBackStorage,
  XmtpInboxReceiverDriver,
  flushPendingConnectBacks,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { loadWalletIdentity } from "../../features/identity/walletIdentity"
import { getAuthService } from "../auth/useAuthenticator"
import { WebStorageAdapter } from "../storage/WebStorageAdapter"
import { WebXmtpClient } from "./WebXmtpClient"
import {
  XmtpLifecycle,
  messagingCapability,
  setXmtpUiState,
  type XmtpClientHandle,
} from "./xmtpLifecycle"

/** Construct the client and mount the stage-2 receive pipeline; runs only as the lock leader. */
async function createLeaderClient(dbEncryptionKey: Uint8Array): Promise<XmtpClientHandle> {
  const config = getConfig()
  const msk = await getAuthService().getSecretKey()
  if (!msk) throw new Error("wallet locked — cannot derive the XMTP identity")
  const storage = new WebStorageAdapter()
  const client = await WebXmtpClient.create({
    msk,
    dbEncryptionKey,
    env: config.xmtpEnv,
    storage,
  })

  // KTD-10: a fresh installation pulls history from the account's other installations.
  if (client.isFirstInstallation) {
    try {
      await client.requestHistorySync()
    } catch (err) {
      console.warn("[XmtpMount] first-installation history sync failed", err)
    }
  }

  const contactStorage = ContactStorage.get()
  const connectBackReceiver = new ConnectBackReceiver(
    IssuedConnectStorage.get(storage),
    // Reverse resolution is retired network-wide (mobile's gateway client is inert too):
    // connect-back senders are added handle-only as pending-handshake rows.
    { resolveByXmtp: async () => null },
    { addOrMergeContact: (entry) => contactStorage.addOrMergeContact(entry) },
    { warn: (message, context) => console.warn(message, context) },
  )

  const driver = XmtpInboxReceiverDriver.getOrCreate({
    xmtp: client,
    // Stage-2 scope: transfers defer, holding the cursor so U10's full receiver ingests them.
    receiver: { processMessage: async () => ({ status: "deferred", reason: "no-account" }) },
    connectBackReceiver,
    ownXmtpAddress: client.xmtpAddress,
    currentAccount: async () => {
      const identity = loadWalletIdentity()
      if (!identity) return null
      return { tag: identity.handle, l2Address: identity.address, rollupId: config.network }
    },
    asyncStorage: storage,
  })
  await driver.start()
  void driver.startStream()

  // Drain the U8-queued connect-backs now that a client exists. Idempotent on the sharer's side.
  void flushPendingConnectBacks(
    PendingConnectBackStorage.get(storage),
    { sendConnectBack: (peer, content) => client.sendConnectBack(peer, content) },
    { log: (message, ...args) => console.warn(message, ...args) },
  ).catch((err) => console.warn("[XmtpMount] connect-back flush failed", err))

  return {
    close: () => {
      XmtpInboxReceiverDriver.resetInstance()
      client.close()
    },
  }
}

export function XmtpMount(): null {
  useEffect(() => {
    if (messagingCapability() !== "ok") {
      setXmtpUiState("unsupported")
      return () => setXmtpUiState("off")
    }
    const lifecycle = new XmtpLifecycle({
      locks: navigator.locks,
      isVisible: () => document.visibilityState === "visible",
      onVisibilityChange: (listener) => {
        document.addEventListener("visibilitychange", listener)
        return () => document.removeEventListener("visibilitychange", listener)
      },
      deriveDbKey: () => getAuthService().getDerivedKey("xmtp-store"),
      createClient: createLeaderClient,
      onState: setXmtpUiState,
      log: (message, ...args) => console.warn(message, ...args),
    })
    lifecycle.start()
    return () => lifecycle.stop()
  }, [])
  return null
}
