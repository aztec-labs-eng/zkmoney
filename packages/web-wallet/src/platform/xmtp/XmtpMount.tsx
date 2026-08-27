/**
 * XmtpMount — side-effect-only component mounted inside WalletGate (unlocked wallet only). Runs the
 * resilient KTD-3 lifecycle: capability gate, visibility-scoped `xmtp-client` Web Lock, and — as
 * leader — the
 * stage-3 full inbox: verified transfer receive, payment-request receive, and connect-back receive
 * via the hoisted driver, plus the pending connect-back outbox flush. A catch-up drain runs on
 * every leader acquisition (unlock / tab promotion); the inbox reads "ready" when it completes or
 * after a bounded wait (KTD-10). Non-leader / unsupported tabs render nothing and only publish the
 * shared UI state.
 */

import { useEffect, useRef } from "react"
import {
  AppNotificationStore,
  ConnectBackReceiver,
  ContactStorage,
  GroupLedgerStore,
  IssuedConnectStorage,
  PendingConnectBackStorage,
  PotSignatureStore,
  RequestReceiver,
  RequestStorage,
  TransactionStorage,
  TransferReceiver,
  XmtpInboxReceiverDriver,
  contactAddedNotificationInput,
  createClaimedTagVerifier,
  createTagForwardResolver,
  flushPendingConnectBacks,
  getActiveNetworkId,
  startRequestFulfillmentReconciler,
  useAssetContext,
  useAztecContext,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { resolveTagForCommit } from "../../features/contacts/registryResolution"
import { loadWalletIdentity } from "../../features/identity/walletIdentity"
import { getAuthService } from "../auth/useAuthenticator"
import { webStorage, type WebStorageAdapter } from "../storage/WebStorageAdapter"
import {
  createContactsByL2,
  createGroupLedgerIngest,
  createNodeAdapter,
  createPotSignatureIngest,
  createRequestBindingResolver,
  createRequestStoreWrites,
  createTransferVerifier,
  type TransferVerifierServices,
} from "./adapters"
import { WebXmtpClient } from "./WebXmtpClient"
import {
  XmtpLifecycle,
  messagingCapability,
  setXmtpInboxState,
  setXmtpSender,
  setXmtpUiState,
  withTimeout,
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
  const storage = webStorage
  const client = await WebXmtpClient.create({
    msk,
    dbEncryptionKey,
    env: config.xmtpEnv,
    storage,
  })
  // Sends are usable the moment the client exists — don't hold them behind the catch-up drain
  // below, which can run for a long time on a fresh installation.
  setXmtpSender(client, client.xmtpAddress)

  try {
    return await mountReceivePipeline(client, storage, services)
  } catch (err) {
    setXmtpSender(null)
    client.close()
    throw err
  }
}

/** The stage-3 receive pipeline over an already-constructed leader client. */
async function mountReceivePipeline(
  client: WebXmtpClient,
  storage: WebStorageAdapter,
  services: () => TransferVerifierServices,
): Promise<XmtpClientHandle> {
  // KTD-10: a fresh installation pulls history from the account's other installations.
  if (client.isFirstInstallation) {
    try {
      await client.requestHistorySync()
    } catch (err) {
      console.warn("[XmtpMount] first-installation history sync failed", err)
    }
  }

  const receiverLogger = {
    warn: (message: string, context?: Record<string, unknown>) => {
      if (context) console.warn(message, context)
      else console.warn(message)
    },
  }
  // The `{ log }` port shape some front-core helpers take, over the same console.warn sink.
  const warnLog = { log: (message: string, ...args: unknown[]) => console.warn(message, ...args) }

  const contactStorage = ContactStorage.get()
  const notifications = AppNotificationStore.get(storage)
  const connectBackReceiver = new ConnectBackReceiver(
    IssuedConnectStorage.get(storage),
    {
      addOrMergeContact: async (entry) => {
        const contact = await contactStorage.addOrMergeContact(entry)
        // The add is silent otherwise — nothing else tells the sharer their link was redeemed.
        // A mint failure must never surface as an add throw: the receiver reads that as a
        // terminal no-add.
        await notifications
          .createIfAbsent(contactAddedNotificationInput(contact, Date.now()))
          .catch((err) => console.warn("[XmtpMount] contact-added notification failed", err))
        return contact
      },
    },
    createClaimedTagVerifier(resolveTagForCommit),
    receiverLogger,
  )

  // Verified transfer receive over the web ports. A first-time verified sender auto-adds to the
  // contact book (registry-verified tag, idempotent merge), mirroring mobile. No consent writes:
  // the driver only processes allowed/unknown conversations.
  const receiver = new TransferReceiver(
    createTransferVerifier(services),
    // Always the Registry with a fresh manifest — the contact cache never vouches for a sender.
    createTagForwardResolver(resolveTagForCommit),
    createContactsByL2(contactStorage),
    // TransactionStorage satisfies the receiver's write port directly.
    TransactionStorage.get(storage),
    createNodeAdapter(() => services().wallet),
    receiverLogger,
  )

  // Binding- and verification-gated — see RequestReceiver. Pot signatures are verified against
  // the pot's roster before they are stored — see PotSignatureIngest; group-ledger entries against
  // the group's roster — see GroupLedgerIngest.
  const requestReceiver = new RequestReceiver(
    createRequestStoreWrites(RequestStorage.get()),
    receiverLogger,
    createRequestBindingResolver(),
    TransactionStorage.get(storage),
    createPotSignatureIngest(
      PotSignatureStore.get(storage),
      localStorage,
      () => services().wallet,
      receiverLogger,
    ),
    createGroupLedgerIngest(GroupLedgerStore.get(storage), localStorage, receiverLogger),
  )

  // Flip pending request rows whose claimed fulfilment tx verifies later.
  const stopReconciler = startRequestFulfillmentReconciler(RequestStorage.get())

  const driver = XmtpInboxReceiverDriver.getOrCreate({
    xmtp: client,
    receiver,
    connectBackReceiver,
    requestReceiver,
    ownXmtpAddress: client.xmtpAddress,
    currentAccount: async () => {
      const identity = loadWalletIdentity()
      // Nameless accounts have no messaging identity yet: XMTP rows key on the tag.
      if (!identity?.handle) return null
      // rollupId is the rollup address published at boot; the driver stamps received rows with it.
      return { tag: identity.handle, l2Address: identity.address, rollupId: getActiveNetworkId()! }
    },
    asyncStorage: storage,
    // A block-not-yet-available transfer holds its conversation cursor and re-verifies each
    // cycle until the receipt carries a block.
  })

  // KTD-10 catch-up: start the loop + stream, then flip the inbox to "ready" once one full drain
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
  void withTimeout(drain, XMTP_CATCH_UP_TIMEOUT_MS, "xmtp catch-up drain")
    .catch(() => {}) // a wedged drain flips "ready" anyway; it keeps running in the background
    .then(() => {
      if (!disposed) setXmtpInboxState("ready")
    })

  // Drain the U8-queued connect-backs now that a client exists. Idempotent on the sharer's side.
  void flushPendingConnectBacks(
    PendingConnectBackStorage.get(storage),
    { sendConnectBack: (peer, content) => client.sendConnectBack(peer, content) },
    warnLog,
  ).catch((err) => console.warn("[XmtpMount] connect-back flush failed", err))

  return {
    close: () => {
      disposed = true
      setXmtpSender(null)
      setXmtpInboxState("idle")
      stopReconciler()
      XmtpInboxReceiverDriver.resetInstance()
      client.close()
    },
  }
}

export function XmtpMount(): null {
  // The lifecycle outlives renders; receivers read the live asset-layer services through this ref
  // (the leader client may be constructed before the token service finishes connecting — the
  // verifier defers until it appears).
  const { tokenService } = useAssetContext()
  const { obsidionWallet } = useAztecContext()
  const servicesRef = useRef<TransferVerifierServices>({ tokenService, wallet: obsidionWallet })
  useEffect(() => {
    servicesRef.current = { tokenService, wallet: obsidionWallet }
  }, [tokenService, obsidionWallet])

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
      createClient: (key) => createLeaderClient(key, () => servicesRef.current),
      onState: setXmtpUiState,
      log: (message, ...args) => console.warn(message, ...args),
    })
    lifecycle.start()
    return () => lifecycle.stop()
  }, [])
  return null
}
