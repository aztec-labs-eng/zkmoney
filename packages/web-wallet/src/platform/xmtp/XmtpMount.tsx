/**
 * XmtpMount — side-effect-only component mounted inside WalletGate (unlocked wallet only). Runs the
 * Capability gate, visibility-scoped `xmtp-client` Web Lock, and — as leader — the
 * stage-3 full inbox: verified transfer receive, payment-request receive, and connect-back receive
 * via the hoisted driver, plus the pending connect-back outbox flush. A catch-up drain runs on
 * every leader acquisition (unlock / tab promotion); the inbox reads "ready" when it completes or
 * after a bounded wait (KTD-10). Non-leader / unsupported tabs render nothing and only publish the
 * shared UI state.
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
import {
  createContactsByL2,
  createNodeAdapter,
  createRequestBindingResolver,
  createRequestStoreWrites,
  createTagForwardResolver,
  createTransactionStoreWrites,
  createTransferVerifier,
  getRequestStorage,
  type TransferVerifierServices,
} from "./adapters"
import { WebXmtpClient } from "./WebXmtpClient"
import {
  XmtpLifecycle,
  messagingCapability,
  setXmtpInboxState,
  setXmtpUiState,
  type XmtpClientHandle,
} from "./xmtpLifecycle"

/** Bound on the KTD-10 catch-up gate: after this the inbox reads "ready" with local content. */
const XMTP_CATCH_UP_TIMEOUT_MS = 120_000

/** Construct the client and mount the full receive pipeline; runs only as the lock leader. */
async function createLeaderClient(
  dbEncryptionKey: Uint8Array,
  services: () => TransferVerifierServices,
): Promise<XmtpClientHandle> {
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

  // A fresh installation pulls history from the account's other installations.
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
    receiverLogger,
  )

  // Verified transfer receive over the web ports. No `registerL2` (security review): a first-time
  // sender is never auto-added — attribution falls back to the raw L2 address. No consent writes
  // either, mirroring mobile: the driver only processes allowed/unknown conversations.
  const receiver = new TransferReceiver(
    createTransferVerifier(services),
    createTagForwardResolver(),
    createContactsByL2(contactStorage),
    createTransactionStoreWrites(TransactionStorage.get(storage)),
    createNodeAdapter(() => services().wallet),
    receiverLogger,
  )

  // Binding-gated: a payment-request message only lands when the DM peer owns the Registry's
  // published XMTP binding for the tag it claims (fresh manifest, same authority as the transfer
  // lane's sender resolution).
  const requestReceiver = new RequestReceiver(
    createRequestStoreWrites(getRequestStorage(storage)),
    receiverLogger,
    createRequestBindingResolver(),
  )

  const driver = XmtpInboxReceiverDriver.getOrCreate({
    xmtp: client,
    // Stage-2 scope: transfers defer, holding the cursor so full receiver ingests them.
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

  // Start the loop + stream, then flip the inbox to "ready" once one full drain
  // completes — or after XMTP_CATCH_UP_TIMEOUT_MS, whichever comes first, so a wedged drain can't
  // pin "catching-up" forever (the drain keeps running in the background; local content shows
  // meanwhile). Not awaited here: client construction is bounded by the lifecycle's own timeout.
  let disposed = false
  setXmtpInboxState("catching-up")
  await driver.start()
  void driver.startStream()
  const drain = driver
    .pollNow()
    .catch((err) => console.warn("[XmtpMount] catch-up drain failed", err))
  void (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      drain,
      new Promise((r) => (timer = setTimeout(r, XMTP_CATCH_UP_TIMEOUT_MS))),
    ])
    clearTimeout(timer)
    if (!disposed) setXmtpInboxState("ready")
  })()

  // Drain the queued connect-backs now that a client exists. Idempotent on the sharer's side.
  void flushPendingConnectBacks(
    PendingConnectBackStorage.get(storage),
    { sendConnectBack: (peer, content) => client.sendConnectBack(peer, content) },
    { log: (message, ...args) => console.warn(message, ...args) },
  ).catch((err) => console.warn("[XmtpMount] connect-back flush failed", err))

  return {
    close: () => {
      disposed = true
      setXmtpInboxState("idle")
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
