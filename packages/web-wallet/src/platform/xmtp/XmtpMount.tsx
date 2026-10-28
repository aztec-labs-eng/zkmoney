/**
 * XmtpMount — side-effect-only component mounted inside WalletGate (unlocked wallet only). Runs the
 * resilient KTD-3 lifecycle: capability gate, visibility-scoped `xmtp-client` Web Lock, and — as
 * leader — the stage-3 inbox: payment-request receive and connect-back receive via the hoisted
 * driver, plus the pending connect-back outbox flush. (Transfer receive is chain-native —
 * the `transferScan` task — and independent of XMTP.) A catch-up drain runs on
 * every leader acquisition (unlock / tab promotion); the inbox reads "ready" when it completes or
 * after a bounded wait (KTD-10). Non-leader / unsupported tabs render nothing and only publish the
 * shared UI state.
 */

import { useEffect, useRef } from "react"
import type { ObsidionWallet } from "@obsidion/sdk"
import {
  bestEffort,
  ConnectBackReceiver,
  ContactStorage,
  GroupLedgerStore,
  IssuedConnectStorage,
  ParkingRequestReceiver,
  PendingConnectBackStorage,
  PotJoinStore,
  PotTicketStore,
  PotSignatureStore,
  RequestReceiver,
  XmtpInboxReceiverDriver,
  createClaimedTagVerifier,
  flushPendingConnectBacks,
  getActiveNetworkId,
  importHistory,
  navigateIdFor,
  startArchivePublisher,
  startHistoryImporter,
  useAztecContext,
  useBootReady,
  useLocalConfigStore,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { resolveTagForCommit } from "../../features/contacts/registryResolution"
import { loadWalletIdentity } from "../../features/identity/walletIdentity"
import { getAuthService } from "../auth/useAuthenticator"
import { accountLocalStorage } from "../storage/accountLocalStorage"
import { session } from "../session"
import { webStorage, type WebStorageAdapter } from "../storage/WebStorageAdapter"
import {
  createGroupLedgerIngest,
  createOwnInboxResolver,
  createPotJoinIngest,
  createPotSavingsIngest,
  createPotSignatureIngest,
  createRequestBindingResolver,
  createRequestSenderPolicy,
  createRequestStoreWrites,
} from "./adapters"
import { WebXmtpClient } from "./WebXmtpClient"
import {
  XmtpLifecycle,
  messagingCapability,
  setParkedReplay,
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
  getWallet: () => ObsidionWallet | undefined,
  signal: AbortSignal,
  allowNonContactRequests: () => boolean,
  onRevoked: () => void,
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
    signal,
    onRevoked,
  })
  if (signal.aborted) {
    client.close()
    throw new Error("xmtp client construction abandoned")
  }
  // Sends are usable the moment the client exists — don't hold them behind the catch-up drain
  // below, which can run for a long time on a fresh installation.
  setXmtpSender(client, client.xmtpAddress)

  try {
    return await mountReceivePipeline(client, storage, getWallet, signal, allowNonContactRequests)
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
  getWallet: () => ObsidionWallet | undefined,
  signal: AbortSignal,
  allowNonContactRequests: () => boolean,
): Promise<XmtpClientHandle> {
  // KTD-10: a fresh installation pulls history from the account's other installations. Must
  // finish before the driver starts so its cursors still sit at zero. No history server on `local`.
  const deviceSyncAvailable = getConfig().xmtpEnv !== "local"
  // Without an archive listing the importer stops at its first import, so it only runs while a
  // fresh installation's sync request is still unanswered.
  let awaitingSyncReply = false
  if (deviceSyncAvailable && client.isFirstInstallation) {
    awaitingSyncReply = !(await importHistory(client, console)).imported
    if (signal.aborted) throw new Error("xmtp client construction abandoned")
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
  const connectBackReceiver = new ConnectBackReceiver(
    IssuedConnectStorage.get(storage),
    {
      addOrMergeContact: async (entry) => {
        const contact = await contactStorage.addOrMergeContact(entry)
        // The add is silent otherwise — nothing else tells the sharer their link was redeemed.
        // Keyed on the XMTP address: a tag-less connect-back is stored handle-only.
        const address = contact.address.toLowerCase()
        void bestEffort(
          "unknown",
          session().notifications.record({
            id: `contact:added:${address}`,
            at: Date.now(),
            kind: "contactAdded",
            data: {
              address,
              contactId: navigateIdFor(contact),
              ...(contact.tag && { tag: contact.tag }),
            },
          }),
        )
        return contact
      },
    },
    createClaimedTagVerifier(resolveTagForCommit),
    receiverLogger,
  )

  // Sender-, binding- and verification-gated — see RequestReceiver. Pot signatures are checked
  // against the pot's committed roster before they are stored — see PotSignatureIngest; group-ledger
  // entries against the group's roster — see GroupLedgerIngest. What this account sent from its
  // other devices arrives here too and is told apart by the authenticated sender inbox.
  const requestReceiver = new RequestReceiver(
    createRequestStoreWrites(session().requests),
    receiverLogger,
    createRequestBindingResolver(),
    createRequestSenderPolicy(contactStorage, allowNonContactRequests),
    createPotSignatureIngest(
      PotSignatureStore.get(storage),
      accountLocalStorage,
      getWallet,
      receiverLogger,
    ),
    createGroupLedgerIngest(GroupLedgerStore.get(storage), accountLocalStorage, receiverLogger),
    createPotJoinIngest(PotJoinStore.get(storage), accountLocalStorage, getWallet, receiverLogger),
    createPotSavingsIngest(
      PotTicketStore.get(storage),
      accountLocalStorage,
      getWallet,
      receiverLogger,
    ),
    createOwnInboxResolver(client),
  )

  // Pot and group messages that name a pot or member this device does not know yet wait here.
  const parking = new ParkingRequestReceiver(requestReceiver, storage)

  const driver = XmtpInboxReceiverDriver.getOrCreate({
    xmtp: client,
    connectBackReceiver,
    requestReceiver: parking,
    ownXmtpAddress: client.xmtpAddress,
    currentAccount: async () => {
      const identity = loadWalletIdentity()
      // Nameless accounts have no messaging identity yet: XMTP rows key on the tag.
      if (!identity?.handle) return null
      // rollupId is the rollup address published at boot; the driver stamps received rows with it.
      return { tag: identity.handle, l2Address: identity.address, rollupId: getActiveNetworkId()! }
    },
    asyncStorage: storage,
  })

  // KTD-10 catch-up: start the loop + stream, then flip the inbox to "ready" once one full drain
  // completes — or after XMTP_CATCH_UP_TIMEOUT_MS, whichever comes first, so a wedged drain can't
  // pin "catching-up" forever (the drain keeps running in the background; local content shows
  // meanwhile). Not awaited here: client construction is bounded by the lifecycle's own timeout.
  let disposed = false
  let stopPublisher: (() => void) | null = null
  setXmtpInboxState("catching-up")
  await driver.start()
  if (signal.aborted) {
    setXmtpInboxState("idle")
    XmtpInboxReceiverDriver.resetInstance()
    // The driver's first poll is already queued; a closed client is what stops it.
    client.close()
    throw new Error("xmtp client construction abandoned")
  }
  setParkedReplay(() => parking.replay())
  void parking.replay()
  const stopImporter = awaitingSyncReply
    ? startHistoryImporter(client, console, () => driver.requestHistoryReplay())
    : null
  void driver.startStream()
  const drain = driver
    .pollNow()
    .catch((err) => console.warn("[XmtpMount] catch-up drain failed", err))
  void withTimeout(drain, XMTP_CATCH_UP_TIMEOUT_MS, "xmtp catch-up drain")
    .catch(() => {}) // a wedged drain flips "ready" anyway; it keeps running in the background
    .then(() => {
      if (disposed) return
      setXmtpInboxState("ready")
      void parking.replay()
      // Publish history for other installations that can access the sync group.
      if (deviceSyncAvailable) stopPublisher = startArchivePublisher(client, console)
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
      stopPublisher?.()
      stopImporter?.()
      setParkedReplay(null)
      setXmtpSender(null)
      setXmtpInboxState("idle")
      XmtpInboxReceiverDriver.resetInstance()
      client.close()
    },
  }
}

export function XmtpMount(): null {
  // The lifecycle outlives renders, so the pot-signature verifier reads the live wallet through
  // this ref: the leader client may be constructed before the wallet finishes connecting, and the
  // verifier defers until it appears.
  const { obsidionWallet } = useAztecContext()
  const walletRef = useRef<ObsidionWallet | undefined>(obsidionWallet)
  useEffect(() => {
    walletRef.current = obsidionWallet
  }, [obsidionWallet])

  const config = useLocalConfigStore()
  const ready = useBootReady("messaging")
  useEffect(() => {
    if (messagingCapability() !== "ok") {
      setXmtpUiState("unsupported")
      return () => setXmtpUiState("off")
    }
    if (!ready) return
    const lifecycle = new XmtpLifecycle({
      locks: navigator.locks,
      isVisible: () => document.visibilityState === "visible",
      onVisibilityChange: (listener) => {
        document.addEventListener("visibilitychange", listener)
        return () => document.removeEventListener("visibilitychange", listener)
      },
      deriveDbKey: () => getAuthService().getDerivedKey("xmtp-store"),
      createClient: (key, signal) =>
        createLeaderClient(
          key,
          () => walletRef.current,
          signal,
          () => config.get("allowNonContactRequests"),
          () => lifecycle.restart(),
        ),
      onState: setXmtpUiState,
      log: (message, ...args) => console.warn(message, ...args),
      // Only the active tab runs the wallet, so no other tab waits on this lock. Holding it while
      // hidden is what lets a pot or group message reach the bell, and a system notification.
      holdWhileHidden: true,
    })
    lifecycle.start()
    return () => lifecycle.stop()
  }, [config, ready])
  return null
}
