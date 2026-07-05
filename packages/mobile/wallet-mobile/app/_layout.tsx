import React, { useEffect, useRef, useState } from "react"
import { StyleSheet, Alert, AppState, type AppStateStatus, DevSettings } from "react-native"
import AsyncStorage from "@react-native-async-storage/async-storage"
import { SecureKeys } from "@obsidion/react-native-keys"
import { SafeAreaProvider } from "react-native-safe-area-context"
import { Stack } from "expo-router"
import { StatusBar } from "expo-status-bar"

import { NativeBootLoadingView } from "../modules/native-ui"

import {
  ObsidionCoreProvider,
  ObsidionAppProvider,
  useAccountContext,
  useAztecContext,
  useStorageContext,
  ActivityFeed,
  SIPADepositStore,
  WithdrawalStorage,
  WithdrawalTrackingService,
  TxLifecycleService,
  TxRaceStorage,
  EncryptedStorageAdapter,
  PendingTxStore,
  TestAlphaAuthService,
  type UseAssetOptions,
} from "@obsidion/front-core"

import { BBRNPrivateKernelProver } from "@obsidion/aztec-react-native-prover"
import { ACVMRNSimulator } from "@obsidion/aztec-react-native-simulator"
import { createStore } from "@obsidion/aztec-sqlite-store"
import { createLogger } from "@aztec/foundation/log"
import { ContractService, Network, L1WithdrawalFinalizationReader } from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { createPublicClient, http } from "viem"
import { resolveWithdrawalWiring } from "../src/wallet/withdrawalWiring"

import {
  AppNotificationStore,
  AsyncStorageAdapter,
  AppAttestStorage,
  BridgeNotificationProducer,
  NotificationProducerRegistry,
  MobileContractServiceStorage,
  TransferReceiveNotificationProducer,
  registerTransferNotificationTargets,
} from "../src/platform"
import { TransactionStorage } from "@obsidion/front-core"
import { startBenchmarkRecorder } from "../src/platform/benchmark/startBenchmarkRecorder"
import { MskDerivedCryptoProvider } from "../src/platform/crypto/MskDerivedCryptoProvider"
import { MobileAlphaAuthService } from "../src/platform/passkey/MobileAlphaAuthService"
import { MobileMasterKeyProvider } from "../src/platform/passkey/MobileMasterKeyProvider"
import { TestModeAsyncStorageMasterKeyVault } from "../src/platform/passkey/TestModeAsyncStorageMasterKeyVault"
import { useAuthenticator, useShakeToReset } from "../src/hooks"
import {
  IS_TEST_ACCOUNT,
  NETWORK,
  USE_HARDCODED_ARTIFACT,
  USE_LOCAL_ARTIFACT_FOR_TOKEN,
  EMAIL_REGISTRY_URL,
  PAYLINK_STORAGE_URL,
  ADDRESS_REGISTRY_URL,
  NODE_URL,
  L1_RPC_URL,
  OXIDE_ENV_OVERRIDE,
} from "../src/config"
import { TARGET_CHAIN } from "../src/wallet/config"

import { EnrollmentProvider } from "../src/contexts/EnrollmentContext"
import { FeeServiceProvider } from "../src/contexts/FeeServiceContext"
import { AppKitProvider, AppKitModal, appKit } from "../src/wallet/appkit"
import { WalletConnectProvider } from "../src/contexts/WalletConnectContext"
import { setL1Addresses, TOKEN_DECIMALS } from "../src/wallet/config"
import { XmtpInboxReceiverDriverMount } from "../src/backend/xmtp/XmtpInboxReceiverDriverMount"
import { PendingHintPollerMount } from "../src/backend/transactions/pendingHintPollerWiring"

const asyncStorageAdapter = new AsyncStorageAdapter()
AppAttestStorage.get(asyncStorageAdapter) // Initialize singleton before EnrollmentProvider
const contractServiceStorage = new MobileContractServiceStorage(NETWORK as Network)

const contractServiceOptions = {
  useHardcodedArtifact: USE_HARDCODED_ARTIFACT,
  useLocalArtifactForToken: USE_LOCAL_ARTIFACT_FOR_TOKEN,
  // An unset EXPO_PUBLIC_ADDRESS_REGISTRY_URL means "use the default
  // registry" — pass undefined so ContractService resolves its per-network
  // default. NEVER pass "" from mobile: the empty string is the deploy
  // script's local-source-of-truth sentinel and would disable both the
  // registry fetch and the oxide manifest overlay.
  addressRegistryURL: ADDRESS_REGISTRY_URL || undefined,
  // The oxide manifest profile selected by EXPO_PUBLIC_OXIDE_ENV (config.ts).
  // `undefined` for staging/unset → ContractService resolves the per-network
  // default; the dev profile for EXPO_PUBLIC_OXIDE_ENV=dev. Same exported value
  // the config.ts release guards inspect, so guard and runtime fetch can never
  // diverge (origin D3).
  oxideEnvProfile: OXIDE_ENV_OVERRIDE,
  onL1AddressesLoaded: setL1Addresses,
}

function PXEInitializer({ children }: { children: React.ReactNode }) {
  const { storageAdapter } = useStorageContext()
  const { currentNetwork, initializePXE } = useAztecContext()
  const [pxeReady, setPxeReady] = useState(false)
  const [pxeError, setPxeError] = useState<string | null>(null)
  const [pxeStage, setPxeStage] = useState<string>("Initializing wallet…")
  const pxeInitRef = useRef(false)

  useEffect(() => {
    const initPXE = async () => {
      // FIX-CRIT1 (cancel-tx review round-2): do NOT gate boot on the
      // React-tree `useAuthenticator` hook — that creates a circular
      // dependency (auth waits on wallet, wallet waits on PXE init,
      // PXE init waits on auth) and bricks cold launch. The mobile
      // auth service is a process-wide singleton (`MobileAlphaAuthService.get()`)
      // that pure-constructs without touching the keychain, so it is
      // safe to acquire eagerly here.
      if (currentNetwork !== null && !pxeInitRef.current) {
        pxeInitRef.current = true
        setPxeError(null)
        try {
          console.log("[_layout.tsx] Initializing PXE...")
          setPxeStage("Initializing wallet…")
          const simulator = new ACVMRNSimulator()
          const prover = new BBRNPrivateKernelProver(simulator)
          const storeLogger = createLogger("pxe:store:sqlite")
          setPxeStage("Loading encrypted storage…")
          const store = await createStore(
            "pxe_data",
            { dataDirectory: currentNetwork.name },
            storeLogger,
          )

          // Construct the encrypted PendingTxStore + TxRaceStorage
          // singletons BEFORE wallet construction so the wallet's
          // `pendingTxStore` write path lands on the same instance the
          // lifecycle service later observes. Both modes wire derived
          // keys through the auth service's `getDerivedKey`, so the
          // encrypted-store wiring works identically.
          //
          // Test mode (`IS_TEST_ACCOUNT=true`) uses
          // `TestModeAsyncStorageMasterKeyVault` — plain AsyncStorage,
          // no biometric prompt on simulator or physical device.
          // Production mode constructs `MobileAlphaAuthService.get()`
          // below, which calls `SecureKeys.*` directly against the iOS
          // Keychain and gates MSK reads behind Face ID.
          // cross-mode Keychain contamination guard. The Keychain MSK
          // slot is shared across modes; a tester who ran an old test build
          // (MSK in Keychain) and now switches to a production build
          // would inherit the stale test MSK on first `getSecretKey()`,
          // silently treating it as a production key. The K256 residue
          // check below detects test-mode AsyncStorage leftovers as a
          // canary; rejecting boot when present prevents cross-mode
          // Keychain contamination from proceeding. The probe uses RAW
          // `AsyncStorage.getItem` (NOT `asyncStorageAdapter`) because
          // the adapter falls back to an empty in-memory map on
          // backing-store failure (AsyncStorageAdapter.ts:24-38) — that
          // would falsely report "no residue" and let production proceed
          // onto possibly-contaminated Keychain. This guard must fail
          // closed: rejection here propagates into PXEInitializer's
          // existing catch, sets `pxeError`, and the loading screen flips
          // to the Reset App error UI.
          if (!IS_TEST_ACCOUNT) {
            const testResidue = await AsyncStorage.getItem("test_k256_private_key")
            if (testResidue !== null) {
              throw new Error(
                "TestModeResidueDetected: Reset App before running production-mode on this install",
              )
            }
          }
          const authService = IS_TEST_ACCOUNT
            ? TestAlphaAuthService.get(
                asyncStorageAdapter,
                new TestModeAsyncStorageMasterKeyVault(),
              )
            : MobileAlphaAuthService.get()
          const cryptoProvider = new MskDerivedCryptoProvider(authService)
          const encryptedAdapter = new EncryptedStorageAdapter(asyncStorageAdapter, cryptoProvider)
          const pendingTxStore = PendingTxStore.get(encryptedAdapter)
          // Side effect: also construct the TxRaceStorage singleton so
          // TxLifecycleBoot picks up the same instance.
          TxRaceStorage.get(encryptedAdapter)
          // Build a MasterKeyProvider that derives ovsk + tsk from the
          // unlocked MSK via the same recovery helpers used by
          // `recover_account`.
          const masterKeyProvider = new MobileMasterKeyProvider(authService)
          setPxeStage("Setting up secure environment…")
          await initializePXE({ prover, store, simulator, pendingTxStore, masterKeyProvider })
          console.log("[_layout.tsx] PXE initialized")
          setPxeStage("Restoring activity…")

          // Ambient per-tx time-benchmark recorder (docs/plans/2026-06-03-001).
          // No-op unless EXPO_PUBLIC_OBSIDION_TX_TIMING_BENCH is set; when on,
          // every real tx appends to a report file in the document dir.
          startBenchmarkRecorder()

          // Activity/bridge bootstrap: initialize singletons + start notification
          // observation before any resume path can emit terminal writes. Each
          // call is lazy + idempotent so an earlier-mount screen that already
          // initialized the singletons is unaffected.
          try {
            // The feed's bridge sources are SIPA deposits and L2->L1 withdrawals.
            // The withdrawal store is an additive second source passed at the
            // feed's first-call (first-call-wins); the tracker that advances its
            // records is boot-wired separately in <WithdrawalTrackingBoot />.
            const sipaDepositStore = SIPADepositStore.get(asyncStorageAdapter)
            void sipaDepositStore.load()
            const withdrawalStore = WithdrawalStorage.get(asyncStorageAdapter)
            void withdrawalStore.load()
            const activityFeed = ActivityFeed.get(sipaDepositStore, withdrawalStore)
            const notificationStore = AppNotificationStore.get(asyncStorageAdapter)
            const notificationProducers = NotificationProducerRegistry.get()
            notificationProducers.register(
              BridgeNotificationProducer.get(activityFeed, notificationStore),
            )

            // Transfer-receive notification producer + target resolver.
            // The producer subscribes to globalEventEmitter.incomingTransfer
            // (emitted by TransactionStore.addIncomingTokenTransaction inside
            // the receive-write lock) and mints one bell-dot entry per
            // verified incoming TokenTransaction. Reconciliation pass on
            // start() catches the failure mode where a receive landed but
            // the prior AppNotificationStore write failed.
            registerTransferNotificationTargets()
            notificationProducers.register(
              TransferReceiveNotificationProducer.getOrCreate({
                notificationStore,
                accountTransactions: async () => {
                  try {
                    return await TransactionStorage.get(asyncStorageAdapter).getTransactions()
                  } catch {
                    // Singleton not yet initialized; reconciliation skips and
                    // the producer still subscribes to live events going
                    // forward.
                    return null
                  }
                },
              }),
            )

            notificationProducers.start()

            // XmtpInboxReceiverDriver is wired in <XmtpInboxReceiverDriverMount />
            // below — it lives inside ObsidionAppProvider so it can reach
            // useAssetContext / useAccountContext / useAztecContext for the
            // TokenService, obsidionAccount, and rollupAddress the driver's
            // currentAccount resolver needs.

          } catch (err) {
            console.warn("[_layout.tsx] bridge resume failed:", err)
          }

          setPxeReady(true)
        } catch (error) {
          pxeInitRef.current = false
          console.error("[_layout.tsx] PXE init failed:", error)
          setPxeError(error instanceof Error ? error.message : "PXE initialization failed")
        }
      }
    }
    initPXE()
  }, [currentNetwork])

  const handleResetFromInit = () => {
    Alert.alert("Reset App", "Clear all data and restart? This will delete your account.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Reset",
        style: "destructive",
        onPress: async () => {
          try {
            await AsyncStorage.clear()
            try {
              await SecureKeys.deleteMasterSecret()
            } catch {}
            const RNFS = require("react-native-fs")
            const dbDir = RNFS.LibraryDirectoryPath
            for (const prefix of [Network.SANDBOX, Network.TESTNET, Network.MAINNET]) {
              const dbName = `${prefix}_pxe_data`
              for (const suffix of ["", "-wal", "-shm"]) {
                try {
                  const path = `${dbDir}/${dbName}${suffix}`
                  if (await RNFS.exists(path)) await RNFS.unlink(path)
                } catch {}
              }
            }
            DevSettings.reload()
          } catch (err) {
            Alert.alert("Error", err instanceof Error ? err.message : "Reset failed")
          }
        },
      },
    ])
  }

  if (!storageAdapter || !pxeReady) {
    return (
      <NativeBootLoadingView
        style={styles.bootLoading}
        errorMessage={pxeError ?? ""}
        loadingStage={pxeError ? "" : pxeStage}
        onResetTap={handleResetFromInit}
      />
    )
  }

  return (
    <ObsidionAppProvider
      registryUrl={EMAIL_REGISTRY_URL}
      paylinkStorageUrl={PAYLINK_STORAGE_URL}
      useAuthenticator={useAuthenticator}
      assetOptions={{
        initialTokensToLoad: ["USDC"],
        // The enclave URL is no longer an option: useAsset reads it from the
        // oxide manifest tuple (ContractService.getOxideClient()) together
        // with the portal — one atomic snapshot. With l1RpcUrl + l1Chain set
        // and a tuple available, it background-connects a TeeSigner and fans
        // it into TokenService + PaylinkService (via AssetContext). Sandbox
        // has no manifest profile, so the connect is skipped there.
        l1RpcUrl: L1_RPC_URL || undefined,
        // Narrowed cast: mobile pulls `viem@2.47.12` while front-core
        // targets `@aztec/viem@2.38.2`. `sepolia` is identical at runtime;
        // the TS mismatch is the two `Chain` types coming from different
        // copies in node_modules. Cast through `unknown` rather than
        // `any` so a hypothetical future contract change in
        // `UseAssetOptions.l1Chain` (e.g. shape requirement) still
        // surfaces here at compile time.
        l1Chain: TARGET_CHAIN as unknown as UseAssetOptions["l1Chain"],
      }}
    >
      <XmtpInboxReceiverDriverMount asyncStorage={asyncStorageAdapter} />
      <PendingHintPollerMount asyncStorage={asyncStorageAdapter} />
      <EnrollmentProvider>
        <FeeServiceProvider>
          <TxLifecycleBoot />
          <WithdrawalTrackingBoot />
          <AppKitProvider instance={appKit}>
            <WalletConnectProvider>
              {children}
              <AppKitModal />
              <BootOverlay />
            </WalletConnectProvider>
          </AppKitProvider>
        </FeeServiceProvider>
      </EnrollmentProvider>
    </ObsidionAppProvider>
  )
}

/**
 * Covers the post-PXE-init window where the tab shell has mounted but the
 * wallet account context is still resolving — including the Face ID prompt
 * that fires during MSK-gated account hydration. Without this overlay, the
 * user briefly sees an empty tab bar over a blank screen before Face ID
 * appears. The overlay keeps the boot loading visuals continuous until
 * `accountExists === true && obsidionAccount` is satisfied.
 *
 * When `accountExists === false` (no account on this install) we let the
 * overlay disappear so the redirect to `/onboarding` (driven by HomeTab's
 * effect) can render unobstructed.
 */
function BootOverlay() {
  const { accountExists, obsidionAccount, unlockError, retryUnlock } = useAccountContext()
  const showOverlay = accountExists === undefined || (accountExists === true && !obsidionAccount)

  // We hold the native view mounted across the dismiss animation: when
  // `showOverlay` flips false we don't unmount immediately, we tell the
  // native side to play its scale+fade animation and only unmount once
  // `onDismissComplete` fires. `keepMounted` decouples our render lifecycle
  // from `showOverlay` so the animation can run to completion.
  const [keepMounted, setKeepMounted] = useState(showOverlay)
  const [isDismissing, setIsDismissing] = useState(false)

  useEffect(() => {
    if (showOverlay) {
      setKeepMounted(true)
      setIsDismissing(false)
    } else if (keepMounted && !isDismissing) {
      setIsDismissing(true)
    }
  }, [showOverlay, keepMounted, isDismissing])

  if (!keepMounted) return null

  // While `accountExists` is still `undefined`, the wallet is checking for
  // a local account; once it's `true` we're waiting on Face ID / MSK-gated
  // account hydration. Distinct labels so the user sees the boot progressing
  // rather than stuck on a single message across the two phases.
  const stage = accountExists === undefined ? "Loading account…" : "Unlocking account…"

  return (
    <NativeBootLoadingView
      style={StyleSheet.absoluteFill}
      loadingStage={stage}
      isDismissing={isDismissing}
      unlockErrorMessage={unlockError ?? ""}
      onRetryUnlock={() => {
        // `retryUnlock` calls `getAccountContract` → `getSecretKey`, which
        // surfaces a fresh Face ID prompt. Fire-and-forget — success
        // installs `obsidionAccount` and flips `showOverlay` false,
        // triggering the dismiss animation; failure leaves `unlockError`
        // set so the user can tap again.
        void retryUnlock()
      }}
      onDismissComplete={() => {
        setKeepMounted(false)
        setIsDismissing(false)
      }}
    />
  )
}

/**
 * Wires the `TxLifecycleService` once the wallet is available.
 *
 * The encrypted `PendingTxStore` and `TxRaceStorage` singletons are
 * constructed during PXE init in `PXEInitializer` so the wallet is built
 * with the same `pendingTxStore` instance this lifecycle service later
 * observes. By the time `TxLifecycleBoot` runs, both singletons already
 * exist — we just re-acquire them via the no-arg getter.
 *
 * BOTH modes (test + production) construct the encrypted singletons;
 * the test path uses `TestAlphaAuthService` with
 * `TestModeAsyncStorageMasterKeyVault` (plain AsyncStorage), and the
 * production path uses `MobileAlphaAuthService` directly (calls
 * `SecureKeys.*` against the iOS Keychain). Both satisfy the
 * `Pick<AlphaAuthService, "getDerivedKey" | "getSecretKey">` shapes the
 * crypto + master-key providers expect.
 *
 * Boot ordering:
 *   1. Wait for `obsidionWallet` (PXE init done).
 *   2. Acquire the already-constructed encrypted `PendingTxStore` +
 *      `TxRaceStorage` singletons.
 *   3. Construct `TxLifecycleService.get({ pendingTxStore, raceStorage, node })`
 *      which attaches `pendingTxStore.onUpdated` synchronously BEFORE
 *      returning so any subsequent wallet write fires the listener.
 *   4. Call `txLifecycleService.resumeAll()` to walk both storages and
 *      reconcile any record that landed before the listener attached.
 *   5. Re-invoke `resumeAll()` on `AppState.change → 'active'`.
 */
function TxLifecycleBoot() {
  const { obsidionWallet } = useAztecContext()
  const lifecycleRef = useRef<TxLifecycleService | null>(null)

  useEffect(() => {
    if (!obsidionWallet) return

    // PXEInitializer constructs the encrypted
    // PendingTxStore + TxRaceStorage singletons in BOTH modes (test and
    // production), so the no-singleton branch is no longer reachable.
    // Children of PXEInitializer only mount after `pxeReady`, which
    // means PendingTxStore.get() / TxRaceStorage.get() are guaranteed
    // to resolve to the singletons constructed above. The
    // proving-progress bridge wires inside TxLifecycleService.attach()
    // (driven by the get(opts) call below) for both modes.
    let cancelled = false
    ;(async () => {
      try {
        const pendingTxStore = PendingTxStore.get()
        const raceStorage = TxRaceStorage.get()

        // 3. Construct the lifecycle service. `get(...)` attaches
        //    `pendingTxStore.onUpdated` BEFORE returning — any subsequent
        //    wallet write fires the listener. Records that landed before
        //    are caught by `resumeAll()` in step 4.
        //
        // The `node` argument: `TxLifecycleService.NodeLike` accepts
        // `getTxReceipt(txHash: string)`, while the wallet's `AztecNode`
        // takes a `TxHash`. We adapt the call shape here — the lifecycle
        // service only ever passes hash strings extracted from records.
        //
        // Note: TxLifecycleService is a singleton; on a wallet identity
        // change the second `.get(...)` call returns the existing instance
        // and ignores the new opts (its `node` closure captures the first
        // wallet). Mid-session wallet swap is a rare path.
        const lifecycle = TxLifecycleService.get({
          pendingTxStore,
          raceStorage,
          node: {
            getTxReceipt: async (txHash: string) =>
              obsidionWallet.node.getTxReceipt(
                txHash as unknown as Parameters<typeof obsidionWallet.node.getTxReceipt>[0],
              ),
          },
        })
        lifecycleRef.current = lifecycle

        // 4. Walk both storages once to catch boot-race writes. (The
        //    race-terminal withdraw subscriber that used to register here
        //    died with the withdrawal feature — sends/paylinks consume race
        //    terminality through the lifecycle service's own writeback.)
        await lifecycle.resumeAll()
      } catch (err) {
        console.warn("[_layout.tsx] TxLifecycleService boot failed:", err)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [obsidionWallet])

  // 5. Foreground re-invocation: every `AppState.change → 'active'` triggers
  // another `resumeAll()` to pick up any record that arrived while the app
  // was backgrounded. Idempotent — `resumeAll` dedupes via `activeProbes`.
  // Also fires a single-flight oxide-manifest refresh: the enclave may have
  // rolled while backgrounded; if the applied tuple changes, the front-core
  // subscriptions (useAsset reconnect / provider reset flow) react.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next: AppStateStatus) => {
      if (next !== "active") return
      try {
        void ContractService.getInstance().getOxideClient()?.refresh()
      } catch {
        // ContractService not constructed yet (early boot) — nothing to refresh.
      }
      const lifecycle = lifecycleRef.current
      if (!lifecycle) return
      lifecycle.resumeAll().catch((err) => {
        console.warn("[_layout.tsx] TxLifecycleService.resumeAll failed:", err)
      })
    })
    return () => {
      subscription.remove()
    }
  }, [])

  return null
}

/**
 * Boot-wires the `WithdrawalTrackingService` once the wallet AND the oxide tuple
 * are available. The tracker WATCHES chain (the relayer is headless), so it needs
 * the Aztec node (burn receipt + published-withdrawal effect) and an sdk
 * `L1WithdrawalFinalizationReader` — the `$isWithdrawalSpent` + release-log reads.
 * front-core originates no contract call: the concrete reader is constructed HERE
 * (mobile may build sdk readers) and injected down into the tracker.
 *
 * The reader + the `withdrawalId`-deriving portal context both need the tuple's
 * `portal`/`pool`/`l2Token`/`rollupVersion`. That mapping is the load-bearing
 * invariant — a wrong `l2Portal` (== `tuple.l2Token`) or chain id yields a wrong
 * `withdrawalId` and `$isWithdrawalSpent` never flips true. The tuple loads
 * asynchronously (manifest fetch) and can be null at first paint, so we seed from
 * `getCurrentTuple()` and also `subscribe()` for the apply. Sandbox has no oxide
 * tuple, so wiring is skipped there (withdrawals are an oxide-rails feature).
 *
 * First-call precedes any withdraw hook `.get()` (which throws un-bootstrapped):
 * this mounts inside `PXEInitializer` alongside `TxLifecycleBoot`, before the tab
 * shell that hosts the withdraw entry points.
 */
function WithdrawalTrackingBoot() {
  const { obsidionWallet } = useAztecContext()
  const trackerRef = useRef<WithdrawalTrackingService | null>(null)

  useEffect(() => {
    if (!obsidionWallet) return
    let cancelled = false

    const wire = (tuple: OxideEnvTuple) => {
      if (cancelled || trackerRef.current) return
      // Sandbox / a not-yet-resolved manifest carries no portal/pool — withdrawals
      // are oxide-rails only, so resolveWithdrawalWiring returns null and we skip
      // rather than derive against empty coords. It also owns the load-bearing
      // tuple→portalContext mapping (see withdrawalWiring.ts + its test).
      const wiring = resolveWithdrawalWiring(tuple, BigInt(TARGET_CHAIN.id))
      if (!wiring) return
      try {
        const publicClient = createPublicClient({
          chain: TARGET_CHAIN,
          transport: http(L1_RPC_URL || undefined),
        })
        const finalizationReader = new L1WithdrawalFinalizationReader(
          // Mobile pulls its own viem while the sdk targets @aztec/viem@2.38 — the
          // clients are runtime-identical; the cast bridges the two Chain/Client
          // type copies (same seam as the l1Chain cast below). Cast to the reader's
          // own expected param type so a real ctor-signature change still surfaces.
          publicClient as unknown as ConstructorParameters<typeof L1WithdrawalFinalizationReader>[0],
          { portal: wiring.portal, pool: wiring.pool },
        )
        const tracker = WithdrawalTrackingService.get({
          store: WithdrawalStorage.get(asyncStorageAdapter),
          node: obsidionWallet.node,
          finalizationReader,
          portalContext: wiring.portalContext,
        })
        trackerRef.current = tracker
        // Re-arm non-terminal persisted records after a cold launch.
        void tracker.resumeAll()
      } catch (err) {
        console.warn("[_layout.tsx] WithdrawalTrackingService boot failed:", err)
      }
    }

    const client = ContractService.getInstance().getOxideClient()
    const seed = client?.getCurrentTuple()
    if (seed) wire(seed)
    // A cached tuple can apply before this subscriber attaches (hence the seed
    // above); subscribe() covers the live-fetch apply on a cold cache.
    const unsubscribe = client?.subscribe(wire)

    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [obsidionWallet])

  // Foreground re-resume — mirrors TxLifecycleBoot. Idempotent (the tracker's
  // poll loop is single-flight); picks up records that advanced while backgrounded.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next: AppStateStatus) => {
      if (next !== "active") return
      trackerRef.current?.resumeAll().catch((err) => {
        console.warn("[_layout.tsx] WithdrawalTrackingService.resumeAll failed:", err)
      })
    })
    return () => {
      subscription.remove()
    }
  }, [])

  return null
}

export default function RootLayout() {
  console.log("[_layout.tsx] Root layout starting...")

  // Release-build-only: shaking the device anywhere surfaces the
  // reset-account confirmation. Mounted at the root so it's active even on the
  // boot/loading screen, before the wallet has finished initializing.
  useShakeToReset()

  return (
    <SafeAreaProvider>
      <ObsidionCoreProvider
        networkConfig={{
          env: NETWORK === Network.SANDBOX ? "development" : "production",
          nodeUrl: NODE_URL || undefined,
          l1RpcUrl: L1_RPC_URL || undefined,
        }}
        storageAdapter={asyncStorageAdapter}
        contractServiceStorage={contractServiceStorage}
        contractServiceOptions={contractServiceOptions}
        isTestAccount={IS_TEST_ACCOUNT}
      >
        <PXEInitializer>
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="(tabs)" />
            <Stack.Screen name="onboarding" />
          </Stack>
          <StatusBar style="light" />
        </PXEInitializer>
      </ObsidionCoreProvider>
    </SafeAreaProvider>
  )
}

const styles = StyleSheet.create({
  bootLoading: {
    flex: 1,
    backgroundColor: "#070707",
  },
})
