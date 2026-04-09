import React, { useEffect, useRef, useState } from "react"
import { View, Text, StyleSheet, ActivityIndicator, TouchableOpacity, Alert, DevSettings } from "react-native"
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
} from "@obsidion/front-core"

import { BBRNPrivateKernelProver } from "@obsidion/aztec-react-native-prover"
import { ACVMRNSimulator } from "@obsidion/aztec-react-native-simulator"
import { createStore } from "@obsidion/aztec-sqlite-store"
import { createLogger } from "@aztec/foundation/log"

import { AsyncStorageAdapter, AppAttestStorage, MobileContractServiceStorage } from "../src/backend"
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
} from "../src/config"

import { EnrollmentProvider } from "../src/contexts/EnrollmentContext"
import { FeeServiceProvider } from "../src/contexts/FeeServiceContext"
import { EnrollmentProgressToast } from "../src/components/ui/EnrollmentProgressToast"
import { AppKitProvider, AppKitModal, appKit } from "../src/wallet/appkit"
import { WalletConnectProvider } from "../src/contexts/WalletConnectContext"

const asyncStorageAdapter = new AsyncStorageAdapter()
AppAttestStorage.get(asyncStorageAdapter) // Initialize singleton before EnrollmentProvider
const contractServiceStorage = new MobileContractServiceStorage(NETWORK)

// Override L2 contract addresses with latest Sepolia deployment
// ;(async () => {
//   const { AztecAddress } = await import("@aztec/stdlib/aztec-address")
//   await contractServiceStorage.setContractAddress(
//     "USDC",
//     AztecAddress.fromString("0x0d200f79b80dd638bdfeaf13ddafb1a80851d4adbf1b74b3a323016e4f8b72bb"),
//   )
//   await contractServiceStorage.setContractAddress(
//     "obsidionTokenBridge",
//     AztecAddress.fromString("0x0bbca173fe9c4e828bda39deeccc6e1c08b962865b44e817e13c94472c7ade02"),
//   )
//   console.log("[_layout] L2 bridge addresses hardcoded")
// })()

const useWindowDimensions = () => ({ width: 375, height: 812 })
const useThemeSystem = () => ({ theme: "light", setTheme: () => {} })

const contractServiceOptions = {
  useHardcodedArtifact: USE_HARDCODED_ARTIFACT,
  useLocalArtifactForToken: USE_LOCAL_ARTIFACT_FOR_TOKEN,
  addressRegistryURL: ADDRESS_REGISTRY_URL,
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
            try { await SecureKeys.deleteMasterSecret() } catch {}
            const RNFS = require("react-native-fs")
            const dbDir = RNFS.LibraryDirectoryPath
            for (const prefix of ["sandbox", "testnet", "mainnet"]) {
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
      assetOptions={{ initialTokensToLoad: ["USDC"] }}
    >
      <EnrollmentProvider>
        <FeeServiceProvider>
          <AppKitProvider instance={appKit}>
            <WalletConnectProvider>
              {children}
              <AppKitModal />
            </WalletConnectProvider>
          </AppKitProvider>
          <EnrollmentProgressToast />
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
          env: NETWORK === "sandbox" ? "development" : "production",
          nodeUrl: NODE_URL || undefined,
          l1RpcUrl: L1_RPC_URL || undefined,
        }}
        storageAdapter={asyncStorageAdapter}
        contractServiceStorage={contractServiceStorage}
        contractServiceOptions={contractServiceOptions}
        useWindowDimensions={useWindowDimensions}
        useThemeSystem={useThemeSystem}
        isTestAccount={IS_TEST_ACCOUNT}
      >
        <PXEInitializer>
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="onboarding" />
            <Stack.Screen name="(tabs)" />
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
