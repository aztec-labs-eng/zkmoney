/**
 * XmtpInboxReceiverDriverMount — side-effect-only React component that
 * owns the runtime tie-in for `XmtpInboxReceiverDriver`.
 *
 *   - The receiver depends on a live `TokenService`, which is only
 *     reachable from React via `useAssetContext`.
 *   - `currentAccount` needs `obsidionAccount.getAddress()` from
 *     `useAccountContext` and `rollupAddress` from `useAztecContext`.
 *   - Mounting under those providers is the only way to read them.
 *
 * The component renders nothing — it constructs the driver when all of
 * (`tokenService`, `obsidionAccount`, `rollupAddress`, XMTP `ready`) are
 * present, starts it, and pauses / resumes on `AppState` transitions.
 *
 * Unmount cleanup stops the driver and resets its singleton so a
 * fast-refresh re-mount gets a fresh instance.
 */

import { useEffect, useRef } from "react"
import { AppState, type AppStateStatus } from "react-native"

import {
  resolveAssetConstants,
  ConnectBackReceiver,
  ContactStorage,
  IssuedConnectStorage,
  PendingConnectBackStorage,
  RequestBroadcaster,
  RequestReceiver,
  TransactionStorage,
  TransferReceiver,
  flushPendingConnectBacks,
  startRequestFulfillmentReconciler,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  XmtpInboxReceiverDriver,
  type Contact,
  type CurrentAccountInfo,
  type IStorageAdapter,
  type PendingHintNodeLike,
  type PendingHintTxReceiptLike,
  type TransactionStoreWrites,
  type XmtpReverseResolver,
} from "@obsidion/front-core"
import { ContractService, Network } from "@obsidion/sdk"
import { NETWORK } from "../../config"
import { RequestDelivery, requestStorageInstance } from "../../utils/requestStorage"
import { resolveTagViaRegistry } from "../../platform/oxide/registryTagResolution"
import { createRequestAnnounce } from "./RequestDeliveryAdapter"
import { createRequestStoreWrites } from "./RequestStoreWritesAdapter"
import { createXmtpSenderAdapter } from "./XmtpSenderAdapter"
import { registerReceiveCatchUp } from "../receiveCatchUp"
import { getOrCreateHintStore } from "../transactions/sharedHintStore"
import { hydrateCurrentWalletIdentity } from "../../profile/currentWalletIdentity"
import { EnsGatewayXmtpClient } from "./EnsGatewayXmtpClient"
import { TagForwardResolverAdapter } from "./TagForwardResolverAdapter"
import { TokenServiceVerifierAdapter } from "./TokenServiceVerifierAdapter"
import { XmtpClientManager } from "./XmtpClientManager"
import { XmtpIdentityService } from "./XmtpIdentityService"
import { logger } from "@/utils/logger"

interface Props {
  asyncStorage: IStorageAdapter
}

export function XmtpInboxReceiverDriverMount({ asyncStorage }: Props): null {
  const { tokenService } = useAssetContext()
  const { obsidionAccount, getSecretKey } = useAccountContext()
  const { rollupAddress, obsidionWallet } = useAztecContext()

  // Refs let the driver's stable currentAccount closure read the latest
  // React-state values each cycle without restarting the driver.
  const obsidionAccountRef = useRef(obsidionAccount)
  const rollupAddressRef = useRef(rollupAddress)
  // `getSecretKey` is re-created on every render of `useAccount`, so binding
  // it as a useEffect dep churns the warm-start effect every render. Keep
  // the latest reference in a ref and read it lazily inside the IIFE.
  const getSecretKeyRef = useRef(getSecretKey)
  useEffect(() => {
    obsidionAccountRef.current = obsidionAccount
    rollupAddressRef.current = rollupAddress
    getSecretKeyRef.current = getSecretKey
  }, [obsidionAccount, rollupAddress, getSecretKey])

  // Restore the XMTP client on warm start. The `XmtpClientManager` singleton
  // gets wiped on every Metro hot reload (and on cold start before any
  // onboarding code runs again), so without this effect the manager stays
  // `idle` and the driver's "wait for ready" subscription below never fires.
  // Idempotent: `ensureClient` no-ops once a client is built, and
  // `prepareXmtpIdentity` swallows errors via its result-status shape.
  //
  // Recovery: if the manager is stuck in `"error"` from a previous attempt
  // (e.g. a `Client.build` failure after a stale native DB lock), reset it
  // first so `ensureClient` actually re-runs `initializeClient` instead of
  // short-circuiting on the cached `client === null` + `state.status` mix.
  useEffect(() => {
    if (!obsidionAccount) {
      return
    }
    const manager = XmtpClientManager.getInstance()
    const status = manager.getState().status
    if (manager.isReady()) {
      return
    }
    if (status === "initializing") {
      return
    }
    let cancelled = false
    void (async () => {
      try {
        if (status === "error") {
          await manager.reset()
        }
        // MobileAlphaAuthService.getSecretKey() de-duplicates parallel
        // callers via inFlightMSK, so concurrent JSI loads no longer
        // collide. The retry remains as defense-in-depth for transient
        // bridge failures during warm start — the native module may not
        // be ready immediately on first frame, and a missing-account-
        // but-secret-exists race during account hydration can transiently
        // return undefined. Both conditions resolve within a few hundred
        // milliseconds, so a bounded retry survives them without
        // stranding the receiver driver in idle.
        const secret = await loadSecretWithRetry(getSecretKeyRef, () => cancelled)
        if (!secret || cancelled) return
        const result = await new XmtpIdentityService().prepareXmtpIdentity(secret)
      } catch (err) {
        logger.warn("[XmtpInboxReceiverDriverMount] warm-start XMTP bootstrap failed:", err)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [obsidionAccount])

  useEffect(() => {
    if (!tokenService || !obsidionAccount || !rollupAddress) return

    // Wait until the XMTP client is ready before constructing the driver —
    // listConversations / messagesAfter throw against an uninitialized
    // client. Subscribe and (re)build on transitions into `ready`.
    const manager = XmtpClientManager.getInstance()
    let active = true
    let driverStarted = false
    let appStateSub: { remove: () => void } | null = null
    let unregisterCatchUp: (() => void) | null = null

    // Flip pending request rows whose claimed fulfilment tx verifies later
    // (driver or hint-poller path). Independent of XMTP readiness.
    const stopReconciler = startRequestFulfillmentReconciler(requestStorageInstance)

    const ensureDriver = async (): Promise<void> => {
      if (!active) return
      if (driverStarted) return
      if (!obsidionWallet) return
      if (!manager.isReady()) return
      driverStarted = true

      const verifier = new TokenServiceVerifierAdapter(tokenService, obsidionWallet)
      const contactStorage = ContactStorage.get()
      const tags = new TagForwardResolverAdapter()

      // Inline ContactsByL2 adapter: ContactStorage doesn't expose an
      // address-keyed lookup, so we filter the entries list. L2 contacts
      // (addressKind unset or "aztec-l2") are the only ones with a `tag`.
      // `registerL2` keeps the current testing/dev auto-add behavior for a
      // verified first-time transfer sender.
      const contacts = {
        findByL2Address: async (addr: string): Promise<{ tag: string } | null> => {
          try {
            const entries = await contactStorage.getEntries()
            const needle = addr.toLowerCase()
            const match = entries.find(
              (e) =>
                e.tag &&
                (e.addressKind ?? "aztec-l2") === "aztec-l2" &&
                e.address.toLowerCase() === needle,
            )
            return match?.tag ? { tag: match.tag } : null
          } catch {
            return null
          }
        },
        registerL2: async ({ tag, l2Address }: { tag: string; l2Address: string }) => {
          try {
            await contactStorage.addEntry({
              name: tag,
              address: l2Address,
              addressKind: "aztec-l2",
              tag,
              verified: true,
            })
          } catch {
            // duplicate etc, no op
          }
        },
      }

      // `.get(asyncStorage)` is idempotent: if app bootstrap already
      // constructed the singleton, this returns the existing instance and
      // ignores the adapter; otherwise it initializes here so the receive
      // pipeline doesn't depend on bootstrap ordering.
      const transactionStorage = TransactionStorage.get(asyncStorage)
      const store: TransactionStoreWrites = {
        findByTxHash: (txHash) => transactionStorage.findByTxHash(txHash),
        addIncomingTokenTransaction: (input) =>
          transactionStorage.addIncomingTokenTransaction(input),
      }

      // Real logger so `TransferReceiver`'s rejection / decoder warns
      // (`[TransferReceiver] verifier rejected { reason }`, etc.) surface
      // in the Metro console. Without this, the default noopLogger swallows
      // them and a rejected receive looks indistinguishable from a
      // never-received message — the cursor advances, no row appears,
      // and there's no breadcrumb explaining why.
      const receiverLogger = {
        warn: (message: string, context?: Record<string, unknown>) => {
          if (context) logger.warn(message, context)
          else logger.warn(message)
        },
      }

      // Structural node adapter so front-core stays @aztec-free at runtime.
      // The Aztec `TxStatus` enum's string values match `AztecReceiptStatus`.
      const nodeAdapter: PendingHintNodeLike = {
        getTxReceipt: async (txHash: string): Promise<PendingHintTxReceiptLike> => {
          // Lazy import — the only @aztec/stdlib symbol needed at runtime.
          const { TxHash } = await import("@aztec/stdlib/tx")
          const receipt = await obsidionWallet.node.getTxReceipt(TxHash.fromString(txHash))
          return {
            status: receipt.status as PendingHintTxReceiptLike["status"],
            blockNumber: receipt.blockNumber,
          }
        },
      }

      // Shared singleton — the poller mount must see writes from this one.
      const hintStore = await getOrCreateHintStore(asyncStorage)

      const receiver = new TransferReceiver(
        verifier,
        tags,
        contacts,
        store,
        nodeAdapter,
        receiverLogger,
      )

      // ── Connect-back (QR / link handshake) receiver ───────────────────────
      // Sharer side: a scanner's connect-back echoes the redeemed UUID back.
      // We look it up in the local issued-connect ledger, reverse-resolve the
      // sender for display, add them as a `qr-scan` contact, then remove the
      // local uuid (single-use). Serverless — there is no blob to revoke. All
      // collaborators injected so front-core stays free of the mobile gateway client.
      const issuedConnectStorage = IssuedConnectStorage.get(asyncStorage)
      const ensXmtpClient = new EnsGatewayXmtpClient()
      const ownXmtpAddress = manager.getState().xmtpAddress ?? null

      // Reverse-resolver adapter: maps `resolveByXmtpAddress(addr, rollupAddress)`
      // onto the front-core `XmtpReverseResolver` port. Use the live Aztec
      // context value, not the optional EXPO_PUBLIC_ROLLUP_ID env var, because
      // sandbox builds often leave that env var empty while the node context has
      // already fetched the real rollup contract address.
      const reverseResolver: XmtpReverseResolver = {
        resolveByXmtp: async (addr: string) => {
          const record = await ensXmtpClient.resolveByXmtpAddress(addr, rollupAddress)
          if (!record) return null
          return { tag: record.tag, l2: record.l2Address }
        },
      }

      // Contacts adapter for the connect-back add path — the no-op-on-dup
      // `addOrMergeContact`. (No `allowConsent` hook: the driver only processes
      // already-consented conversations, so the sender's DM is consented by the
      // time the connect-back is dispatched.)
      const connectBackContacts = {
        addOrMergeContact: (entry: Contact) => contactStorage.addOrMergeContact(entry),
      }

      const connectBackReceiver = new ConnectBackReceiver(
        issuedConnectStorage,
        reverseResolver,
        connectBackContacts,
        receiverLogger,
      )

      const currentAccount = async (): Promise<CurrentAccountInfo | null> => {
        const account = obsidionAccountRef.current
        const rollupId = rollupAddressRef.current
        if (!account || !rollupId) return null

        const l2Address = account.getAddress()?.toString()
        if (!l2Address) return null

        const identity = await hydrateCurrentWalletIdentity({ l2Address })
        if (!identity.tag) return null

        return { tag: identity.tag, l2Address, rollupId }
      }

      // ── Payment-request receiver + delivery seam ─────────────────────────
      // The receiver handles incoming announce / fulfilled / declined messages;
      // the delivery seam reassigns the `RequestDelivery` stub so an outgoing
      // contact request is actually announced over XMTP. Binding-gated (the DM
      // peer must own the Registry's published XMTP binding for the claimed
      // tag, fresh manifest) AND verification-gated: a fulfilled signal only
      // flips a row once the cited tx exists as a verified receive matching
      // the request (looked up here, or later via the reconciler below).
      const requestReceiver = new RequestReceiver(
        createRequestStoreWrites(),
        receiverLogger,
        {
          resolveXmtpBinding: async (tag: string) => {
            const resolution = await resolveTagViaRegistry(tag)
            return resolution.status === "resolved" ? (resolution.xmtpAddress ?? null) : null
          },
        },
        {
          findVerifiedReceive: async (txHash: string) => {
            const tx = await transactionStorage.findByTxHash(txHash)
            if (!tx || tx.action !== "receive") return null
            return {
              tokenAddress: tx.token.address,
              decimals: tx.token.decimals,
              amount: tx.token.amount,
            }
          },
        },
      )
      const requestBroadcaster = new RequestBroadcaster(createXmtpSenderAdapter(manager))
      RequestDelivery.announce = createRequestAnnounce({
        broadcaster: requestBroadcaster,
        resolveXmtpAddress: async (tag) => {
          const resolution = await resolveTagViaRegistry(tag)
          return resolution.status === "resolved" ? resolution.xmtpAddress : null
        },
        currentAccount: async () => {
          const acct = await currentAccount()
          return acct ? { tag: acct.tag, rollupId: acct.rollupId } : null
        },
        getToken: async () => {
          try {
            const addr = await ContractService.getInstance().getContractAddress("assertedToken")
            if (!addr) return null
            const bold = resolveAssetConstants(NETWORK as Network).BOLD
            return {
              address: addr.toString(),
              symbol: bold.symbol,
              decimals: bold.decimals,
            }
          } catch {
            return null
          }
        },
      })

      try {
        const driver = XmtpInboxReceiverDriver.getOrCreate({
          xmtp: manager,
          receiver,
          connectBackReceiver,
          requestReceiver,
          ownXmtpAddress,
          currentAccount,
          asyncStorage,
          hintStore,
          logger: {
            log: (...args: unknown[]) => logger.log(...args),
            warn: (...args: unknown[]) => logger.warn(...args),
          },
          // Verbose per-cycle logs (cycle start / listConversations /
          // filterConsented) drown out tx logs during a send and aren't
          // needed once the receive flow is exercised. Flip back to `true`
          // when diagnosing why the bot's payment isn't lighting the bell.
          debug: false,
        })

        await driver.start()
        void driver.startStream()
        logger.log("[XmtpDriverMount] driver started")

        // Drain the connect-back retry outbox now that XMTP is ready — an
        // offline scan may have queued a connect-back whose send failed — and
        // again on each foreground transition below. Idempotent on the sharer's
        // side, so resending a since-delivered entry is a harmless no-op.
        const flushOutbox = (): void => {
          void flushPendingConnectBacks(
            PendingConnectBackStorage.get(asyncStorage),
            { sendConnectBack: (peer, content) => manager.sendConnectBack(peer, content) },
            { log: (m, ...a) => logger.warn(m, ...a) },
          ).catch((err) => logger.warn("[XmtpDriverMount] connect-back flush failed", err))
        }
        flushOutbox()

        // The effect may have torn down while we awaited `driver.start()`;
        // bail before registering so a stopped driver's closure never leaks
        // into the module-level registry (cleanup already ran / will run, and
        // resetInstance() stops this instance).
        if (!active) return

        // Let pull-to-refresh force a fresh receiver cycle on demand (same
        // effect as a foreground transition), so a just-received transfer is
        // ingested without waiting for the 5s poll or an app restart. `pollNow`
        // (not `pollOnce`) so a cycle already mid-flight doesn't make the
        // gesture a no-op. order 0: runs before the hint poller in a pass.
        unregisterCatchUp = registerReceiveCatchUp(() => driver.pollNow(), 0)

        // Pause polling + stream while backgrounded; resume on foreground. Ignore
        // `inactive` (Control Center, call banners — transient). driver.stop() also
        // tears down the stream + any reconnect timer.
        appStateSub = AppState.addEventListener("change", (status: AppStateStatus) => {
          if (status === "background") {
            driver.stop()
          } else if (status === "active") {
            void driver.start()
            void driver.startStream()
            flushOutbox()
          }
        })
      } catch (err) {
        // Reset so the next subscribe-fire (or remount) retries cleanly.
        driverStarted = false
        logger.warn("[XmtpDriverMount] ensureDriver threw", err)
      }
    }

    const unsubscribe = manager.subscribe((state) => {
      if (state.status !== "ready") return
      void ensureDriver()
    })

    // Defensive double-call. `subscribe` already fires the listener
    // synchronously with current state, but if it raced past `ready`
    // earlier we'd still pick it up here. `ensureDriver` is idempotent.
    void ensureDriver()

    return () => {
      active = false
      unsubscribe()
      appStateSub?.remove()
      unregisterCatchUp?.()
      stopReconciler()
      XmtpInboxReceiverDriver.resetInstance()
    }
  }, [tokenService, obsidionAccount, rollupAddress, asyncStorage])

  return null
}

/**
 * Retry `getSecretKey()` a few times with backoff. Each retry catches both a
 * thrown rejection AND a falsy return, since `authService.getSecretKey()`
 * may swallow native errors and return `undefined`. Bails immediately if
 * the caller flags `cancelled`.
 */
async function loadSecretWithRetry<T>(
  ref: { current: () => Promise<T | undefined> },
  isCancelled: () => boolean,
): Promise<T | undefined> {
  const delaysMs = [200, 400, 800, 1600]
  for (let attempt = 0; attempt <= delaysMs.length; attempt++) {
    if (isCancelled()) return undefined
    try {
      const value = await ref.current()
      if (value) return value
    } catch (err) {
      logger.warn("[XmtpDriverMount] getSecretKey threw on attempt", attempt, err)
    }
    if (attempt === delaysMs.length) break
    await new Promise<void>((resolve) => setTimeout(resolve, delaysMs[attempt]))
  }
  return undefined
}
