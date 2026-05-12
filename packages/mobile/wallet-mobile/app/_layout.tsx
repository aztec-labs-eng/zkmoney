import React, { useEffect, useRef, useState } from "react"
import {
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
  TouchableOpacity,
  Alert,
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
  DepositStorage,
  DepositTrackingService,
  ActivityFeed,
  WithdrawalStorage,
  WithdrawalTrackingService,
} from "@obsidion/front-core"

import { BBRNPrivateKernelProver } from "@obsidion/aztec-react-native-prover"
import { ACVMRNSimulator } from "@obsidion/aztec-react-native-simulator"
import { createStore } from "@obsidion/aztec-sqlite-store"
import { createLogger } from "@aztec/foundation/log"
import { Network } from "@obsidion/sdk"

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
import { AccountStorage } from "@obsidion/front-core"
import { upsertDepositL1WalletContact } from "../src/platform/bridge"
import { useAuthenticator } from "../src/hooks"
import {
  IS_TEST_ACCOUNT,
  NETWORK,
  USE_HARDCODED_ARTIFACT,
  USE_LOCAL_ARTIFACT_FOR_TOKEN,
  EMAIL_REGISTRY_URL,
  ENS_GATEWAY_URL,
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
import { setL1Addresses, TOKEN_DECIMALS } from "../src/wallet/config"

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
          await initializePXE(prover, store, simulator)
          console.log("[_layout.tsx] PXE initialized")

          // Activity/bridge bootstrap: initialize singletons + start notification
          // observation before any resume path can emit terminal writes. Each
          // call is lazy + idempotent so an earlier-mount screen that already
          // initialized the singletons is unaffected.
          try {
            const depositStore = DepositStorage.get(asyncStorageAdapter)
            const withdrawalStore = WithdrawalStorage.get(asyncStorageAdapter)
            const activityFeed = ActivityFeed.get(depositStore, withdrawalStore)
            const notificationStore = AppNotificationStore.get(asyncStorageAdapter)
            const notificationProducers = NotificationProducerRegistry.get()
            notificationProducers.register(
              BridgeNotificationProducer.get(activityFeed, notificationStore),
            )

            // Transfer-receive notification producer + target resolver.
            // The producer subscribes to globalEventEmitter.receiveWritten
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
                    const account = await AccountStorage.get().getAccount()
                    return account?.transactions ?? null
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

            // TODO(Unit 5b — follow-up): construct + start XmtpInboxReceiverDriver.
            // The driver class is fully implemented + unit-tested in
            // `src/backend/xmtp/XmtpInboxReceiverDriver.ts`; what's still
            // missing is the runtime tie-in:
            //   - A reachable TransferReceiver instance. Needs TokenService
            //     (via useAssetContext) + ContactStorage + TagService +
            //     TransactionStore plus the two adapters in
            //     src/backend/xmtp/{TokenServiceVerifierAdapter,
            //     TagForwardResolverAdapter}.ts.
            //   - currentAccount resolver: tag (from
            //     XmtpIdentityService.getRegisteredTag — accessor to add),
            //     l2Address (from useAccountContext().obsidionAccount.getAddress()),
            //     rollupId (from useAztecContext().rollupAddress).
            //   - AppState listener: pause on "background", resume on
            //     "active", ignore "inactive". Mirrors `profile.tsx`'s
            //     AppState.addEventListener shape.
            // Because this needs React contexts not reachable from the
            // PXEInitializer effect's plain async body, the construction
            // should live in a dedicated component (e.g. a sibling
            // `<XmtpInboxReceiverDriverMount />`) mounted under the same
            // providers. The producer above already lights the bell for
            // the open-DM path via useXmtpConversation; this driver is
            // the always-on coverage piece.

            const depositTracker = DepositTrackingService.get({
              store: depositStore,
              gatewayUrl: ENS_GATEWAY_URL,
              tokenDecimals: TOKEN_DECIMALS,
              onFundingWalletDetected: upsertDepositL1WalletContact,
            })
            await depositTracker.resumeAll()
            await depositTracker.reviveExpired()

            const withdrawalTracker = WithdrawalTrackingService.get({
              store: withdrawalStore,
              relayerUrl: RELAYER_URL,
            })
            await withdrawalTracker.resumeAll()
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
          <AppKitProvider instance={appKit}>
            <WalletConnectProvider>
              {children}
              <AppKitModal />
            </WalletConnectProvider>
          </AppKitProvider>
        </FeeServiceProvider>
      </EnrollmentProvider>
    </ObsidionAppProvider>
  )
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
