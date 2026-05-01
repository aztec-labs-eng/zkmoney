import React, { useEffect, useRef, useState } from "react"
import {
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
  TouchableOpacity,
  Alert,
  AppState,
  type AppStateStatus,
  DevSettings,
} from "react-native"
import AsyncStorage from "@react-native-async-storage/async-storage"
import { SecureKeys } from "@obsidion/react-native-keys"
import { SafeAreaProvider } from "react-native-safe-area-context"
import { Stack } from "expo-router"
import { StatusBar } from "expo-status-bar"

import {
  ObsidionCoreProvider,
  ObsidionAppProvider,
  useAztecContext,
  useStorageContext,
  BridgeActivityFeed,
  DepositStorage,
  WithdrawalStorage,
  WithdrawalTrackingService,
  TxLifecycleService,
  TxRaceStorage,
  EncryptedStorageAdapter,
  PendingTxStore,
} from "@obsidion/front-core"

import { BBRNPrivateKernelProver } from "@obsidion/aztec-react-native-prover"
import { ACVMRNSimulator } from "@obsidion/aztec-react-native-simulator"
import { createStore } from "@obsidion/aztec-sqlite-store"
import { createLogger } from "@aztec/foundation/log"
import { Network } from "@obsidion/sdk"

import { AsyncStorageAdapter, AppAttestStorage, MobileContractServiceStorage } from "../src/platform"
import { MskDerivedCryptoProvider } from "../src/platform/crypto/MskDerivedCryptoProvider"
import { MobileAlphaAuthService } from "../src/platform/passkey/MobileAlphaAuthService"
import { MobileMasterKeyProvider } from "../src/platform/passkey/MobileMasterKeyProvider"
import { useAuthenticator } from "../src/hooks"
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
  RELAYER_URL,
  SENDER_DISCOVERY_URL,
} from "../src/config"

import { EnrollmentProvider } from "../src/contexts/EnrollmentContext"
import { FeeServiceProvider } from "../src/contexts/FeeServiceContext"
import { AppKitProvider, AppKitModal, appKit } from "../src/wallet/appkit"
import { WalletConnectProvider } from "../src/contexts/WalletConnectContext"
import { setL1Addresses } from "../src/wallet/config"

const asyncStorageAdapter = new AsyncStorageAdapter()
AppAttestStorage.get(asyncStorageAdapter) // Initialize singleton before EnrollmentProvider
const contractServiceStorage = new MobileContractServiceStorage(NETWORK as Network)

const contractServiceOptions = {
  useHardcodedArtifact: USE_HARDCODED_ARTIFACT,
  useLocalArtifactForToken: USE_LOCAL_ARTIFACT_FOR_TOKEN,
  addressRegistryURL: ADDRESS_REGISTRY_URL,
  onL1AddressesLoaded: setL1Addresses,
}

function PXEInitializer({ children }: { children: React.ReactNode }) {
  const { storageAdapter } = useStorageContext()
  const { currentNetwork, initializePXE } = useAztecContext()
  const [pxeReady, setPxeReady] = useState(false)
  const [pxeError, setPxeError] = useState<string | null>(null)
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
          const simulator = new ACVMRNSimulator()
          const prover = new BBRNPrivateKernelProver(simulator)
          const storeLogger = createLogger("pxe:store:sqlite")
          const store = await createStore(
            "pxe_data",
            { dataDirectory: currentNetwork.name },
            storeLogger,
          )

          // C1 (cancel-tx review): construct the encrypted PendingTxStore +
          // TxRaceStorage singletons BEFORE wallet construction so the
          // wallet's `pendingTxStore` write path lands on the same instance
          // the lifecycle service later observes. The test-account path
          // skips this and the wallet falls back to its
          // `InMemoryPendingTxStore` default — `getDerivedKey` is the
          // capability switch.
          let pendingTxStore: PendingTxStore | undefined
          let masterKeyProvider: MobileMasterKeyProvider | undefined
          if (!IS_TEST_ACCOUNT) {
            const mobileAuth = MobileAlphaAuthService.get()
            const cryptoProvider = new MskDerivedCryptoProvider(mobileAuth)
            const encryptedAdapter = new EncryptedStorageAdapter(asyncStorageAdapter, cryptoProvider)
            pendingTxStore = PendingTxStore.get(encryptedAdapter)
            // Side effect: also construct the TxRaceStorage singleton so
            // TxLifecycleBoot picks up the same instance.
            TxRaceStorage.get(encryptedAdapter)
            // C2: build a MasterKeyProvider that derives ovsk + tsk from the
            // session-cached MSK via the same recovery helpers used by
            // `recover_account`.
            masterKeyProvider = new MobileMasterKeyProvider(mobileAuth)
          }
          await initializePXE({ prover, store, simulator, pendingTxStore, masterKeyProvider })
          console.log("[_layout.tsx] PXE initialized")

          // Bridge bootstrap: initialize singletons + resume in-flight
          // withdrawals here (not in useWithdrawIntegration) so cold-launching
          // straight to the Activity tab still picks up stalled work. Each
          // call is lazy + idempotent so an earlier-mount screen that already
          // initialized the singletons is unaffected.
          try {
            const depositStore = DepositStorage.get(asyncStorageAdapter)
            const withdrawalStore = WithdrawalStorage.get(asyncStorageAdapter)
            BridgeActivityFeed.get(depositStore, withdrawalStore)
            const tracker = WithdrawalTrackingService.get({
              store: withdrawalStore,
              relayerUrl: RELAYER_URL,
            })
            await tracker.resumeAll()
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
    if (pxeError) {
      return (
        <View style={styles.loadingContainer}>
          <Text style={styles.errorText}>Failed to initialize wallet</Text>
          <Text style={styles.errorDetail}>{pxeError}</Text>
          <TouchableOpacity style={styles.resetButton} onPress={handleResetFromInit}>
            <Text style={styles.resetButtonText}>Reset App</Text>
          </TouchableOpacity>
        </View>
      )
    }
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#5b5fc7" />
        <Text style={styles.loadingText}>
          {!storageAdapter ? "Loading..." : "Initializing wallet..."}
        </Text>
        <TouchableOpacity style={styles.resetButton} onPress={handleResetFromInit}>
          <Text style={styles.resetButtonText}>Reset App</Text>
        </TouchableOpacity>
      </View>
    )
  }

  return (
    <ObsidionAppProvider
      registryUrl={EMAIL_REGISTRY_URL}
      paylinkStorageUrl={PAYLINK_STORAGE_URL}
      useAuthenticator={useAuthenticator}
      assetOptions={{
        initialTokensToLoad: ["USDC"],
        relayerUrl: RELAYER_URL,
        senderDiscoveryUrl: SENDER_DISCOVERY_URL,
      }}
    >
      <EnrollmentProvider>
        <FeeServiceProvider>
          <TxLifecycleBoot />
          {NETWORK !== Network.SANDBOX && appKit ? (
            <AppKitProvider instance={appKit}>
              <WalletConnectProvider>
                {children}
                <AppKitModal />
              </WalletConnectProvider>
            </AppKitProvider>
          ) : (
            <WalletConnectProvider>{children}</WalletConnectProvider>
          )}
        </FeeServiceProvider>
      </EnrollmentProvider>
    </ObsidionAppProvider>
  )
}

/**
 * Wires the U7 `TxLifecycleService` once the wallet and the unlocked
 * `MobileAlphaAuthService` are both available.
 *
 * After C1 (cancel-tx review), the encrypted `PendingTxStore` and
 * `TxRaceStorage` singletons are constructed during PXE init in
 * `PXEInitializer` so the wallet is built with the same `pendingTxStore`
 * instance this lifecycle service later observes. By the time
 * `TxLifecycleBoot` runs, both singletons already exist — we just
 * re-acquire them via the no-arg getter.
 *
 * Boot ordering (R26/R27 / U8):
 *   1. Wait for `obsidionWallet` (PXE init done) AND a
 *      `MobileAlphaAuthService` authService.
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
  const wiredRef = useRef(false)
  const lifecycleRef = useRef<TxLifecycleService | null>(null)

  useEffect(() => {
    if (wiredRef.current) return
    if (!obsidionWallet) return

    // FIX-CRIT1 (cancel-tx review round-2): no longer reads the React
    // `authService` (the boot deadlock fix removed that dependency).
    // The PXEInitializer either constructed the encrypted singletons
    // (mobile non-test) or skipped them (test path). The
    // `PendingTxStore.get()` try/catch below is the capability switch.
    let cancelled = false
    ;(async () => {
      try {
        // 1+2. Re-acquire the singletons constructed during PXE init.
        // `get()` with no arg throws if the singleton isn't initialized;
        // that should never happen here because PXEInitializer always runs
        // ahead of TxLifecycleBoot (children of PXEInitializer can only
        // mount after `pxeReady`).
        let pendingTxStore: PendingTxStore
        let raceStorage: TxRaceStorage
        try {
          pendingTxStore = PendingTxStore.get()
          raceStorage = TxRaceStorage.get()
        } catch (err) {
          console.warn(
            "[_layout.tsx] TxLifecycleBoot: encrypted store singletons not ready, skipping:",
            err,
          )
          // U1 (round-4 MUST-FIX 3, round-5 MUST-FIX 2): test-account boot
          // skips encrypted-store attach but still needs the proving-progress
          // bridge live so async-send's synth-row pipeline works.
          // `subscribeToProvingProgress` is independent of the pending/race
          // stores; `.get()` with no opts is safe (constructor is empty,
          // `attach()` only runs when options are passed). Do NOT assign to
          // `lifecycleRef` — the foreground `resumeAll` loop depends on the
          // attached state.
          try {
            TxLifecycleService.get().subscribeToProvingProgress()
          } catch (bridgeErr) {
            console.warn(
              "[_layout.tsx] subscribeToProvingProgress failed in test-account boot:",
              bridgeErr,
            )
          }
          return
        }

        // 3. Construct the lifecycle service. `get(...)` attaches
        //    `pendingTxStore.onUpdated` BEFORE returning — any subsequent
        //    wallet write fires the listener. Records that landed before
        //    are caught by `resumeAll()` in step 4.
        //
        // The `node` argument: `TxLifecycleService.NodeLike` accepts
        // `getTxReceipt(txHash: string)`, while the wallet's `AztecNode`
        // takes a `TxHash`. We adapt the call shape here — the lifecycle
        // service only ever passes hash strings extracted from records.
        const lifecycle = TxLifecycleService.get({
          pendingTxStore,
          raceStorage,
          node: {
            getTxReceipt: async (txHash: string) =>
              obsidionWallet.node.getTxReceipt(txHash as unknown as Parameters<
                typeof obsidionWallet.node.getTxReceipt
              >[0]),
          },
        })
        lifecycleRef.current = lifecycle

        // 4. Walk both storages once to catch boot-race writes.
        await lifecycle.resumeAll()

        if (cancelled) return
        wiredRef.current = true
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
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next: AppStateStatus) => {
      if (next !== "active") return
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

export default function RootLayout() {
  console.log("[_layout.tsx] Root layout starting...")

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
  loadingContainer: {
    flex: 1,
    backgroundColor: "#111534",
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
  },
  loadingText: {
    color: "#9ca3af",
    fontSize: 16,
  },
  errorText: {
    color: "#ff4444",
    fontSize: 18,
    fontWeight: "600",
  },
  errorDetail: {
    color: "#9ca3af",
    fontSize: 14,
    textAlign: "center",
    paddingHorizontal: 32,
  },
  resetButton: {
    marginTop: 24,
    paddingVertical: 12,
    paddingHorizontal: 32,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "#ff4444",
  },
  resetButtonText: {
    color: "#ff4444",
    fontSize: 14,
    fontWeight: "600",
  },
})
