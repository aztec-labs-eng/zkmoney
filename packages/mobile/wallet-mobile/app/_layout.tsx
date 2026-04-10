import React, { useEffect, useRef, useState } from "react"
import { View, Text, StyleSheet, ActivityIndicator, Linking } from "react-native"
import { SafeAreaProvider } from "react-native-safe-area-context"
import { Stack } from "expo-router"
import { StatusBar } from "expo-status-bar"
import { handleResponse } from "@coinbase/wallet-mobile-sdk"
import { ADDRESS_REGISTRY_URL, EMAIL_REGISTRY_URL } from "@obsidion/sdk"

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
} from "../src/config"

import { EnrollmentProvider } from "../src/contexts/EnrollmentContext"
import { FeeServiceProvider } from "../src/contexts/FeeServiceContext"
import { EnrollmentProgressToast } from "../src/components/ui/EnrollmentProgressToast"
import { AppKitProvider, AppKitModal, appKit } from "../src/wallet/appkit"
import { WalletConnectProvider } from "../src/contexts/WalletConnectContext"

const asyncStorageAdapter = new AsyncStorageAdapter()
const contractServiceStorage = new MobileContractServiceStorage(NETWORK)

// Override L2 contract addresses with latest Sepolia deployment
;(async () => {
  const { AztecAddress } = await import("@aztec/stdlib/aztec-address")
  await contractServiceStorage.setContractAddress(
    "USDC",
    AztecAddress.fromString("0x0d200f79b80dd638bdfeaf13ddafb1a80851d4adbf1b74b3a323016e4f8b72bb"),
  )
  await contractServiceStorage.setContractAddress(
    "obsidionTokenBridge",
    AztecAddress.fromString("0x0bbca173fe9c4e828bda39deeccc6e1c08b962865b44e817e13c94472c7ade02"),
  )
  await contractServiceStorage.setContractAddress(
    "sponsorFPC",
    AztecAddress.fromString("0x15b7a9a3d3685e053bffec6bd35dfeb4beb2616831a8e93b65c0493bcb5b4138"),
  )
  console.log("[_layout] L2 bridge addresses hardcoded")
})()

const useWindowDimensions = () => ({ width: 375, height: 812 })
const useThemeSystem = () => ({ theme: "light", setTheme: () => {} })

const contractServiceOptions = {
  useHardcodedArtifact: USE_HARDCODED_ARTIFACT,
  useLocalArtifactForToken: USE_LOCAL_ARTIFACT_FOR_TOKEN,
  addressRegistryURL: ADDRESS_REGISTRY_URL,
}

// L2 bridge contract address — must be registered as a PXE sender so the
// mobile wallet discovers claim_private notes (bridge mints tokens for the
// recipient from its own contract context).
const OBSIDION_TOKEN_BRIDGE_ADDRESS =
  "0x0bbca173fe9c4e828bda39deeccc6e1c08b962865b44e817e13c94472c7ade02"

function PXEInitializer({ children }: { children: React.ReactNode }) {
  const { storageAdapter } = useStorageContext()
  const { currentNetwork, initializePXE, obsidionWallet } = useAztecContext()
  const [pxeReady, setPxeReady] = useState(false)
  const [pxeError, setPxeError] = useState<string | null>(null)
  const pxeInitRef = useRef(false)
  const senderRegisteredRef = useRef(false)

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

  // Register the bridge contract as a sender so the PXE will discover
  // claim_private notes that mint_to_private emits from the bridge's context.
  useEffect(() => {
    if (!pxeReady || !obsidionWallet || senderRegisteredRef.current) return
    senderRegisteredRef.current = true
    ;(async () => {
      try {
        const { AztecAddress } = await import("@aztec/stdlib/aztec-address")
        const bridgeAddress = AztecAddress.fromString(OBSIDION_TOKEN_BRIDGE_ADDRESS)
        await obsidionWallet.pxe.registerSender(bridgeAddress)
        console.log("[_layout.tsx] Registered bridge as sender:", bridgeAddress.toString())
      } catch (err) {
        senderRegisteredRef.current = false
        console.warn("[_layout.tsx] Failed to register bridge as sender:", err)
      }
    })()
  }, [pxeReady, obsidionWallet])

  if (!storageAdapter || !pxeReady) {
    if (pxeError) {
      return (
        <View style={styles.loadingContainer}>
          <Text style={styles.errorText}>Failed to initialize wallet</Text>
          <Text style={styles.errorDetail}>{pxeError}</Text>
        </View>
      )
    }
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#5b5fc7" />
        <Text style={styles.loadingText}>
          {!storageAdapter ? "Loading..." : "Initializing wallet..."}
        </Text>
      </View>
    )
  }

  return (
    <ObsidionAppProvider
      registryUrl={EMAIL_REGISTRY_URL}
      googleClientId={""}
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
        env={"production"}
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
})
