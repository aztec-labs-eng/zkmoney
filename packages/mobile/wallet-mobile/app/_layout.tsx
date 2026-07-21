import React, { useEffect, useMemo, useRef, useState } from "react"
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
  AccountStorage,
  ActivityFeed,
  ChainTipWatcher,
  ConfirmationTracker,
  SIPADepositStore,
  WithdrawalStorage,
  WithdrawalTrackingService,
  TxLifecycleService,
  TxRaceStorage,
  EncryptedStorageAdapter,
  PendingTxStore,
  ZkJwtStorage,
  TestAlphaAuthService,
  connectReconcileToWatcher,
  createOxideTeeSignerSource,
  generationStorePrefix,
  manifestCanonicalVersion,
  prePrefixLineageVersion,
  runFreezeSweep,
  runReorgReconcilePass,
  type ConfirmationOutcome,
  type TeeSignerSource,
} from "@obsidion/front-core"

import { adoptLegacyPxeStore } from "../src/utils/adoptLegacyPxeStore"
import { getGenerationToolchain } from "../src/platform/generationToolchain"
import { createV4BootWallet } from "../src/platform/v4BootWallet"
import { GENERATIONS } from "@obsidion/core/constants"
import type { GenerationManifestEntry } from "@obsidion/core/types"
import { createStore } from "@obsidion/aztec-sqlite-store"
import { createLogger } from "@aztec/foundation/log"
import { ContractService, Network, L1WithdrawalFinalizationReader, syncPXE } from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { createPublicClient, http } from "viem"
import { resolveWithdrawalWiring } from "../src/wallet/withdrawalWiring"
import {
  handleWithdrawRaceTerminal,
  replayTerminalRaceRecords,
} from "../src/wallet/withdrawRaceHandlers"

import {
  AppNotificationStore,
  AsyncStorageAdapter,
  AppAttestStorage,
  BridgeNotificationProducer,
  NotificationProducerRegistry,
  MobileContractServiceStorage,
  TransferReceiveNotificationProducer,
  registerTransferNotificationTargets,
  PaylinkClaimedNotificationProducer,
  registerPaylinkClaimedNotificationTargets,
  ReorgNotificationProducer,
  registerReorgNotificationTargets,
  resolveGenerationArtifact,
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
  ENABLE_MAINNET,
  USE_HARDCODED_ARTIFACT,
  USE_LOCAL_ARTIFACT_FOR_TOKEN,
  EMAIL_REGISTRY_URL,
  ADDRESS_REGISTRY_URL,
  NODE_URL,
  L1_RPC_URL,
  OXIDE_ENV_OVERRIDE,
  toDeviceUrl,
} from "../src/config"
import { TARGET_CHAIN } from "../src/wallet/config"

import { EnrollmentProvider } from "../src/contexts/EnrollmentContext"
import { FeeServiceProvider } from "../src/contexts/FeeServiceContext"
import { AppKitProvider, AppKitModal, appKit } from "../src/wallet/appkit"
import { WalletConnectProvider } from "../src/contexts/WalletConnectContext"
import { setL1Addresses, TOKEN_DECIMALS } from "../src/wallet/config"
import { XmtpInboxReceiverDriverMount } from "../src/backend/xmtp/XmtpInboxReceiverDriverMount"
import { PaylinkClaimReconcilerMount } from "../src/backend/paylink/PaylinkClaimReconcilerMount"
import { PendingHintPollerMount } from "../src/backend/transactions/pendingHintPollerWiring"
import { RefundFlowProvider } from "../src/refund/RefundFlowProvider"
import { RequestResultProvider } from "../src/requests/RequestResultProvider"
import { MigrationMount } from "../src/migration/MigrationMount"
import { BottomSheetProvider } from "../src/contexts/BottomSheetContext"
import { PaylinkClaimProvider } from "../src/contexts/PaylinkClaimContext"
import { PaylinkClaimMount } from "../src/components/PaylinkClaimMount"
import { PaymentRequestClaimMount } from "../src/components/PaymentRequestClaimMount"
import { ErrorModalHost } from "../src/components/ErrorModalHost"
import { UserProfileProvider } from "../src/profile/useUserProfile"
import { logger } from "@/utils/logger"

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
  // Hardcoded-artifact generation seam: on a v4-canonical device the on-chain
  // classes are the v4 compilation, so registration uses the vendored v4 set.
  resolveGenerationArtifact,
  onL1AddressesLoaded: setL1Addresses,
}

function PXEInitializer({ children }: { children: React.ReactNode }) {
  const { storageAdapter } = useStorageContext()
  const { currentNetwork, initializePXE } = useAztecContext()
  const [pxeReady, setPxeReady] = useState(false)
  const [pxeError, setPxeError] = useState<string | null>(null)
  const [pxeStage, setPxeStage] = useState<string>("Initializing wallet…")
  const pxeInitRef = useRef(false)

  // Pick the TEE signer source for the active network and hand it to
  // `useAsset` (which is environment-agnostic). All networks attest the
  // enclave from the oxide manifest tuple — sandbox's is the mock TEE/enclave
  // (see docs/mobile/sandbox.md), registered on-chain by the launcher's
  // `--with-enclave` flag. `transformEnclaveUrl` rewrites `localhost` to the
  // dev-machine LAN IP on a physical device (sandbox only, via `toDeviceUrl`;
  // a no-op elsewhere since a real remote enclave URL has no `localhost` to
  // rewrite). Memoised to a stable reference — `useAsset`'s connect effect
  // re-runs when it changes.
  const teeSignerSource = useMemo<TeeSignerSource | undefined>(() => {
    return L1_RPC_URL
      ? createOxideTeeSignerSource({
          l1RpcUrl: L1_RPC_URL,
          // Narrowed cast: mobile pulls `viem@2.47.12` while front-core targets
          // `@aztec/viem@2.38.2`. `TARGET_CHAIN` is identical at runtime; the TS
          // mismatch is the two `Chain` types from different node_modules copies.
          l1Chain: TARGET_CHAIN as unknown as Parameters<
            typeof createOxideTeeSignerSource
          >[0]["l1Chain"],
          transformEnclaveUrl: toDeviceUrl,
        })
      : undefined
  }, [])

  useEffect(() => {
    const initPXE = async () => {
      // Do NOT gate boot on the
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
          logger.log("[_layout.tsx] Initializing PXE...")
          setPxeStage("Initializing wallet…")
          // The canonical generation's {simulator, prover}, not a hardcoded
          // version. Same classes/order as before for v5.
          const { simulator, prover } = await getGenerationToolchain(manifestCanonicalVersion())
          const storeLogger = createLogger("pxe:store:sqlite")
          setPxeStage("Loading encrypted storage…")
          // Store keyed by generation×network (`v{N}_${network}_pxe_data`).
          // Adopt (rename) the legacy unprefixed store first so a pre-upgrade
          // user's store isn't orphaned. It was written by the pre-prefix
          // lineage (oldest generation) — post-cutover that is the FROZEN
          // generation, not the canonical one the live store opens under.
          const lineagePrefix = generationStorePrefix(
            prePrefixLineageVersion(),
            currentNetwork.name,
          )
          await adoptLegacyPxeStore(currentNetwork.name, lineagePrefix)
          const genPrefix = generationStorePrefix(manifestCanonicalVersion(), currentNetwork.name)
          const store = await createStore("pxe_data", { dataDirectory: genPrefix }, storeLogger)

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

          // Surface the Face ID unlock prompt at the START of the loading
          // screen instead of near its end. Reading the MSK from the iOS
          // Keychain is what triggers Face ID (the slot's `.biometryAny`
          // access control)
          //
          // Correctness: `MobileAlphaAuthService.get()` is the SAME singleton
          // `useAuthenticator` later hands to `useAccount`, and
          // `getSecretKey()` caches the MSK for the process + de-dups
          // in-flight reads — so the later `useAccount` read (and any
          // encrypted-store consumer that races us) collapses onto this one
          // Keychain round-trip and never re-prompts. We call the singleton
          // DIRECTLY (never via the `useAuthenticator` React hook) to keep
          // the FIX-CRIT1 boot-deadlock guard above intact. Gated on
          // `hasAccount()` so a fresh-install / onboarding device (no stored
          // account, hence no MSK) never prompts. On Face ID cancel
          // `getSecretKey()` resolves `undefined` (it does not throw) and
          // leaves the cache cold, so the existing `useAccount` retry path
          // re-prompts exactly as before — no behavior regression. The
          // warm-up is best-effort: any failure just falls back to the lazy
          // read and must never block or fail boot.
          void (async () => {
            try {
              if (await AccountStorage.get(asyncStorageAdapter).hasAccount()) {
                await authService.getSecretKey()
              }
            } catch (err) {
              logger.warn("[_layout.tsx] MSK biometric warm-up skipped:", err)
            }
          })()

          const cryptoProvider = new MskDerivedCryptoProvider(authService)
          const encryptedAdapter = new EncryptedStorageAdapter(asyncStorageAdapter, cryptoProvider)
          const pendingTxStore = PendingTxStore.get(encryptedAdapter)
          // Side effect: also construct the TxRaceStorage singleton so
          // TxLifecycleBoot picks up the same instance.
          TxRaceStorage.get(encryptedAdapter)
          // Prime the ZkJwtStorage singleton so createZkJwtService (lazily
          // built in the claim screen) encrypts the proof cache at rest with
          // this same mode-resolved crypto provider.
          ZkJwtStorage.get(encryptedAdapter)
          // Build a MasterKeyProvider that derives ovsk + tsk from the
          // unlocked MSK via the same recovery helpers used by
          // `recover_account`.
          const masterKeyProvider = new MobileMasterKeyProvider(authService)
          setPxeStage("Setting up secure environment…")
          // Generation seam: a stack:"v4" canonical generation must build its
          // wallet from the frozen sdk create path — front-core's v5 node
          // client can't handshake a 4.3.0 node (see v4BootWallet).
          const canonical = GENERATIONS.find(
            (g: GenerationManifestEntry) => g.version === manifestCanonicalVersion(),
          )
          logger.log("[_layout.tsx] boot generation", {
            canonicalVersion: manifestCanonicalVersion(),
            stack: canonical?.stack ?? "v5",
            bootPath: canonical?.stack === "v4" ? "v4BootWallet" : "v5",
          })
          if (canonical?.stack === "v4") {
            const wallet = await createV4BootWallet({
              nodeUrl: currentNetwork.nodeUrl,
              dataDirectory: genPrefix,
              isTestAccount: IS_TEST_ACCOUNT,
              prover,
              store,
              simulator,
              pendingTxStore,
              masterKeyProvider,
              network: currentNetwork.type as Network,
              contractOptions: contractServiceOptions,
            })
            await initializePXE({ wallet })
          } else {
            await initializePXE({ prover, store, simulator, pendingTxStore, masterKeyProvider })
          }
          logger.log("[_layout.tsx] PXE initialized")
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

            // Paylink-claimed notification producer + target resolver. Mirrors
            // the transfer-receive wiring: subscribes to
            // globalEventEmitter.paylinkClaimed (emitted by PaylinkClaimReconciler
            // on the unclaimed -> claimed transition) and mints one bell entry per
            // claimed sent paylink, deduped on the create txHash.
            registerPaylinkClaimedNotificationTargets()
            notificationProducers.register(
              PaylinkClaimedNotificationProducer.getOrCreate({
                notificationStore,
                accountTransactions: async () => {
                  try {
                    return await TransactionStorage.get(asyncStorageAdapter).getTransactions()
                  } catch {
                    return null
                  }
                },
              }),
            )

            // Reorg alert producer + target resolver. Live outcomes come from the
            // ConfirmationTracker subscription; cold-start reconcile outcomes are
            // fed through the same handler by <ReorgBoot />'s onOutcome.
            registerReorgNotificationTargets()
            notificationProducers.register(
              ReorgNotificationProducer.getOrCreate({
                notificationStore,
                subscribeToOutcomes: (listener) => ConfirmationTracker.get().subscribe(listener),
              }),
            )

            notificationProducers.start()

            // XmtpInboxReceiverDriver is wired in <XmtpInboxReceiverDriverMount />
            // below — it lives inside ObsidionAppProvider so it can reach
            // useAssetContext / useAccountContext / useAztecContext for the
            // TokenService, obsidionAccount, and rollupAddress the driver's
            // currentAccount resolver needs.

          } catch (err) {
            logger.warn("[_layout.tsx] bridge resume failed:", err)
          }

          setPxeReady(true)
        } catch (error) {
          pxeInitRef.current = false
          logger.error("[_layout.tsx] PXE init failed:", error)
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
      useAuthenticator={useAuthenticator}
      assetOptions={{
        initialTokensToLoad: ["BOLD"],
        // The hook background-connects this signer and fans it into
        // TokenService + PaylinkService (via AssetContext). The source
        // encapsulates the enclave-vs-sandbox decision (see above).
        teeSignerSource,
      }}
    >
      <XmtpInboxReceiverDriverMount asyncStorage={asyncStorageAdapter} />
      <PaylinkClaimReconcilerMount />
      <PendingHintPollerMount asyncStorage={asyncStorageAdapter} />
      <EnrollmentProvider>
        <FeeServiceProvider>
          <TxLifecycleBoot />
          <WithdrawalTrackingBoot />
          <ReorgBoot />
          <AppKitProvider instance={appKit}>
            <WalletConnectProvider>
              <RefundFlowProvider>
                <RequestResultProvider>
                  {/* Above MigrationMount: it reads useCurrentWalletIdentity for reclaim tag. */}
                  <UserProfileProvider>
                    <MigrationMount>{children}</MigrationMount>
                  </UserProfileProvider>
                </RequestResultProvider>
              </RefundFlowProvider>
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
    let raceTerminalUnsub: (() => void) | undefined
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
        // takes a `TxHash`. Convert the string to a `TxHash` before the call —
        // the node client rejects a raw string, and a plain cast lets the
        // throw slip past the poll loop's swallowed catch, stranding every
        // poll-tracked row at PENDING. Mirrors the same probe in
        // pendingHintPollerWiring + XmtpInboxReceiverDriverMount.
        //
        // Note: TxLifecycleService is a singleton; on a wallet identity
        // change the second `.get(...)` call returns the existing instance
        // and ignores the new opts (its `node` closure captures the first
        // wallet). Mid-session wallet swap is a rare path.
        const lifecycle = TxLifecycleService.get({
          pendingTxStore,
          raceStorage,
          node: {
            getTxReceipt: async (txHash: string) => {
              const { TxHash } = await import("@aztec/stdlib/tx")
              return obsidionWallet.node.getTxReceipt(TxHash.fromString(txHash))
            },
          },
        })
        lifecycleRef.current = lifecycle

        // 4. Walk both storages once to catch boot-race writes. Sends and
        //    paylinks consume race terminality through the lifecycle
        //    service's own writeback; withdraw rows need the dedicated
        //    race-terminal subscriber registered in step 5 below.
        await lifecycle.resumeAll()

        if (cancelled) return

        // 5. Race-terminal subscriber for withdraw rows. Boot-only
        //    registration site: a component-mount registration would (a)
        //    miss the activity-tab cold-launch case where the WithdrawFlow
        //    page isn't mounted, and (b) double-fire branches if both boot
        //    and the component register subscribers concurrently. Single
        //    registration site = boot. Dependencies (storage + tracker) are
        //    resolved via `.get()` at handler-fire time — NOT captured here —
        //    so a mid-session wallet-identity change never leaves a handler
        //    pointing at a stale instance, and the handler always sees the
        //    tracker `WithdrawalTrackingBoot` boot-wires from the oxide
        //    manifest tuple (which can apply after this subscriber attaches).
        //    The tracker's no-arg `.get()` throws until it is bootstrapped;
        //    on sandbox it never is, but no withdraw rows exist there either
        //    (withdrawals are oxide-rails only), so the guard skips cleanly.
        if (cancelled) return

        raceTerminalUnsub = lifecycle.subscribe((event) => {
          if (event.type !== "race-terminal") return
          void (async () => {
            let tracker: WithdrawalTrackingService
            try {
              tracker = WithdrawalTrackingService.get()
            } catch {
              // Tracker not bootstrapped (sandbox / pre-manifest). Any race
              // here is a send/paylink the withdraw handler would no-op on,
              // so skipping is safe.
              return
            }
            await handleWithdrawRaceTerminal(event, {
              storage: WithdrawalStorage.get(asyncStorageAdapter),
              tracker,
            })
          })().catch((err) => {
            logger.warn("[_layout.tsx] handleWithdrawRaceTerminal threw:", err)
          })
        })

        // Replay any already-terminal race records persisted from a prior
        // session through the handler. The polling loop only emits
        // race-terminal events on FRESH terminalizations; a record that
        // terminalized in a prior session (whose writeback didn't land
        // before the app died) needs an explicit replay or it stays stuck.
        // The handler is idempotent (cancelByLocalId/tracker.watch/patch all
        // guard against re-fire), so replay is safe. Wrapped so a
        // not-yet-bootstrapped tracker (cold manifest cache) throws into the
        // catch rather than the boot path — the next foreground resume
        // replays once `WithdrawalTrackingBoot` has wired the tracker.
        if (cancelled) return
        try {
          const terminalRaces = raceStorage.list().filter((r) => r.terminalState !== undefined)
          await replayTerminalRaceRecords(
            terminalRaces,
            {
              storage: WithdrawalStorage.get(asyncStorageAdapter),
              tracker: WithdrawalTrackingService.get(),
            },
            () => cancelled,
          )
        } catch (err) {
          logger.warn("[_layout.tsx] terminal-race replay skipped:", err)
        }
      } catch (err) {
        logger.warn("[_layout.tsx] TxLifecycleService boot failed:", err)
      }
    })()

    return () => {
      cancelled = true
      raceTerminalUnsub?.()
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
        logger.warn("[_layout.tsx] TxLifecycleService.resumeAll failed:", err)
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
        logger.warn("[_layout.tsx] WithdrawalTrackingService boot failed:", err)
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
        logger.warn("[_layout.tsx] WithdrawalTrackingService.resumeAll failed:", err)
      })
    })
    return () => {
      subscription.remove()
    }
  }, [])

  return null
}

/**
 * Boot-wires the reorg layer: ChainTipWatcher + ConfirmationTracker singletons over
 * structural node adapters, the reconcile pass on boot / foreground / deep-reorg, the
 * PXE-anchor regression producer (R6), and the generation-freeze stand-down (R20 —
 * rollupVersion vs the manifest-canonical generation, the same source detectGenerations
 * reads; checked once per reconcile run). Paylink-claim and SIPA-sweep L1 re-checks are
 * NOT wired here — their own mounts already re-run on boot and foreground.
 */
function ReorgBoot() {
  const { obsidionWallet } = useAztecContext()
  const watcherRef = useRef<ChainTipWatcher | null>(null)
  const trackerRef = useRef<ConfirmationTracker | null>(null)
  const runReconcileRef = useRef<(() => void) | null>(null)
  const freezeSweepRanRef = useRef(false)

  useEffect(() => {
    if (!obsidionWallet) return
    let cancelled = false
    const unsubs: Array<() => void> = []

    // Structural adapters: front-core is @aztec-free, so branded node types are
    // converted to plain numbers/strings here. Receipt hash conversion mirrors
    // TxLifecycleBoot's TxHash.fromString probe.
    const tipNode = {
      getBlockNumber: async () => Number(await obsidionWallet.node.getBlockNumber()),
      getBlockHeader: async (n: number) => {
        const block = await obsidionWallet.node.getBlock(
          n as Parameters<typeof obsidionWallet.node.getBlock>[0],
        )
        if (!block) return undefined
        return {
          number: Number(block.number),
          hash: block.hash?.toString?.() ?? String(block.hash),
        }
      },
    }
    const receiptNode = {
      getTxReceipt: async (txHash: string) => {
        const { TxHash } = await import("@aztec/stdlib/tx")
        const receipt = await obsidionWallet.node.getTxReceipt(TxHash.fromString(txHash))
        // executionResult is only set on mined receipts ("success" | "reverted").
        const exec = (receipt as { executionResult?: string }).executionResult
        return {
          status: receipt.status?.toString?.() ?? String(receipt.status),
          blockNumber: receipt.blockNumber !== undefined ? Number(receipt.blockNumber) : undefined,
          blockHash: receipt.blockHash?.toString?.(),
          executionResult: exec === "success" || exec === "reverted" ? exec : undefined,
        }
      },
    }

    const watcher = ChainTipWatcher.get({ node: tipNode })
    const tracker = ConfirmationTracker.get({
      node: receiptNode,
      transactionStorage: TransactionStorage.get(asyncStorageAdapter),
    })
    watcherRef.current = watcher
    trackerRef.current = tracker
    unsubs.push(tracker.connectWatcher(watcher))
    // The bare get() returns the singleton TxLifecycleBoot attaches; subscribe works
    // regardless of attach order.
    unsubs.push(tracker.registerLifecycleHandoff(TxLifecycleService.get()))

    // Reconcile, freeze-sweep, and tracker outcomes all ride the same alert path (R10).
    const handleOutcome = (outcome: ConfirmationOutcome) =>
      ReorgNotificationProducer.getOrCreate({
        notificationStore: AppNotificationStore.get(asyncStorageAdapter),
        subscribeToOutcomes: (listener) => ConfirmationTracker.get().subscribe(listener),
      }).handleOutcome(outcome)

    // R20 freeze probe: rollupVersion drifting from this build's canonical generation
    // means the active generation froze. One mismatch only arms a pending signal (a lone
    // bad read must not terminal-fail every watched payment); a second consecutive
    // mismatch confirms — latched, no unfreeze — and runs the once-per-launch freeze
    // sweep so persisted rows get terminal demotes + exit-required notices even on a
    // cold launch into a frozen generation. A matching probe disarms; a probe error
    // keeps the latched state.
    let frozen = false
    let pendingFreezeSignal = false
    const isFrozen = async (): Promise<boolean> => {
      if (frozen) return true
      try {
        const info = await obsidionWallet.node.getNodeInfo()
        if (Number(info.rollupVersion) === manifestCanonicalVersion()) {
          pendingFreezeSignal = false
          return false
        }
        if (!pendingFreezeSignal) {
          pendingFreezeSignal = true
          return true // unconfirmed: skip the pass, don't freeze yet
        }
        frozen = true
        watcher.setFrozen(true)
        tracker.setFrozen(true)
        if (!freezeSweepRanRef.current) {
          freezeSweepRanRef.current = true
          await runFreezeSweep({
            transactionStorage: TransactionStorage.get(asyncStorageAdapter),
            withdrawalStorage: WithdrawalStorage.get(asyncStorageAdapter),
            onOutcome: handleOutcome,
          }).catch((err: unknown) => {
            console.warn("[_layout.tsx] freeze sweep failed:", err)
          })
        }
      } catch {
        // probe failed — keep the latched state
      }
      return frozen
    }

    // R6 anchor-regression producer: the PXE's synced block going backwards across a
    // sync is a reorg signal. Divergence starts one past the regressed anchor.
    let lastPxeAnchor: number | undefined
    const reportAnchor = async () => {
      try {
        const pxe = obsidionWallet.pxe as {
          getSyncedBlockHeader?: () => Promise<{ getBlockNumber(): number }>
        }
        const header = await pxe.getSyncedBlockHeader?.()
        if (!header) return
        const anchor = Number(header.getBlockNumber())
        const prev = lastPxeAnchor
        lastPxeAnchor = anchor
        if (prev !== undefined && anchor < prev) watcher.reportAnchorRegression(anchor + 1)
      } catch {
        // anchor read unavailable — skip
      }
    }

    const runPass = async () => {
      if (cancelled || (await isFrozen())) return
      await runReorgReconcilePass({
        node: receiptNode,
        tracker,
        transactionStorage: TransactionStorage.get(asyncStorageAdapter),
        withdrawalStorage: WithdrawalStorage.get(asyncStorageAdapter),
        sipaDepositStore: SIPADepositStore.get(asyncStorageAdapter),
        raceStorage: TxRaceStorage.get(),
        l1Checks: {
          // Withdrawal finalization re-check (R15): re-arm the phase watcher; it
          // re-reads the burn receipt and $isWithdrawalSpent. Un-bootstrapped
          // (sandbox / cold manifest) throws into the pass's guarded catch.
          rerunWithdrawalFinalization: () => WithdrawalTrackingService.get().resumeAll(),
        },
        kickPxeSync: () => syncPXE(obsidionWallet.pxe),
        onOutcome: handleOutcome,
      })
      await reportAnchor()
    }

    // One trailing-edge serialized runner shared by boot, foreground, and the watcher's
    // deep-reorg gate — overlapping triggers queue exactly one re-run instead of
    // interleaving receipt walks.
    let passRunning = false
    let passQueued = false
    const runPassSerialized = async () => {
      if (passRunning) {
        passQueued = true
        return
      }
      passRunning = true
      try {
        do {
          passQueued = false
          await runPass().catch((err) => {
            console.warn("[_layout.tsx] reorg reconcile failed:", err)
          })
        } while (passQueued)
      } finally {
        passRunning = false
      }
    }
    runReconcileRef.current = () => void runPassSerialized()

    unsubs.push(connectReconcileToWatcher(watcher, runPassSerialized))
    watcher.start()
    tracker.start()
    runReconcileRef.current()

    return () => {
      cancelled = true
      runReconcileRef.current = null
      watcherRef.current = null
      trackerRef.current = null
      for (const unsub of unsubs) unsub()
      watcher.stop()
      tracker.stop()
    }
  }, [obsidionWallet])

  // Foreground: restart the watch loops and reconcile; background: stop polling.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next: AppStateStatus) => {
      if (next === "active") {
        watcherRef.current?.start()
        trackerRef.current?.start()
        runReconcileRef.current?.()
      } else {
        watcherRef.current?.stop()
        trackerRef.current?.stop()
      }
    })
    return () => {
      subscription.remove()
    }
  }, [])

  return null
}

export default function RootLayout() {
  logger.log("[_layout.tsx] Root layout starting...")

  // Release-build-only: shaking the device anywhere surfaces the
  // reset-account confirmation. Mounted at the root so it's active even on the
  // boot/loading screen, before the wallet has finished initializing.
  useShakeToReset()

  return (
    <SafeAreaProvider>
      <ObsidionCoreProvider
        networkConfig={{
          activeNetwork: NETWORK,
          nodeUrl: NODE_URL || undefined,
          l1RpcUrl: L1_RPC_URL || undefined,
          enableMainnet: ENABLE_MAINNET,
        }}
        storageAdapter={asyncStorageAdapter}
        contractServiceStorage={contractServiceStorage}
        contractServiceOptions={contractServiceOptions}
        isTestAccount={IS_TEST_ACCOUNT}
      >
        <PXEInitializer>
          <UserProfileProvider>
            <BottomSheetProvider>
              <PaylinkClaimProvider>
                <Stack screenOptions={{ headerShown: false }}>
                  <Stack.Screen name="(tabs)" />
                  <Stack.Screen name="profile" />
                  <Stack.Screen name="settings" />
                  <Stack.Screen name="onboarding" />
                </Stack>
                {/* Global paylink-claim sheet + deeplink listener. Lives over
                    every tab (inside BottomSheetProvider for tab-bar hiding and
                    ObsidionAppProvider for the claim hooks) so a deeplinked
                    link surfaces the Accept/Decline sheet over Home, not just
                    inside the Send tab. */}
                <PaylinkClaimMount />
                {/* Inbound payment-request deeplinks route to the Send tab's
                    fulfill flow (see PaymentRequestClaimMount). */}
                <PaymentRequestClaimMount />
                {/* Global error/info modal: see src/errors/errorModal.ts. */}
                <ErrorModalHost />
              </PaylinkClaimProvider>
            </BottomSheetProvider>
          </UserProfileProvider>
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
