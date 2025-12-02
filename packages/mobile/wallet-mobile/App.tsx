// ============================================================================
// CRITICAL: Polyfills are loaded in index.ts BEFORE this file
// ============================================================================
// Apply schema validation fix BEFORE any @aztec imports
import { verifySchemaFixApplied } from "./src/patches/schemaFix"

console.log("🔍 [App.tsx] Verifying schema fix...")
verifySchemaFixApplied()
console.log("✅ [App.tsx] Schema fix verified")

import React, { useEffect } from "react"
import { NavigationContainer } from "@react-navigation/native"
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs"
import { StatusBar } from "expo-status-bar"
import { EMAIL_REGISTRY_URL } from "@obsidion/sdk"

// Import front-core providers
import {
  ObsidionCoreProvider,
  ObsidionAppProvider,
  useAztecContext,
  useStorageContext,
} from "@obsidion/front-core"

// Import React Native native prover and SQLite store
import { BBRNPrivateKernelProver } from "@obsidion/aztec-react-native-prover"
import { NativeACVMSimulator } from "@aztec/simulator/client"
import { createStore } from "@obsidion/aztec-sqlite-store"
import { createLogger } from "@aztec/foundation/log"

// Import storage adapters
import { AsyncStorageAdapter, MobileContractServiceStorage } from "./src/backend"

// Import hooks
import { useAuthenticator, useCommunicator } from "./src/hooks"

// Import screens
import { HomeScreen } from "./src/screens/HomeScreen"
import { AccountScreen } from "./src/screens/AccountScreen"
import { ExploreScreen } from "./src/screens/ExploreScreen"

// Import IconSymbol component
import { IconSymbol } from "./src/components/ui/icon-symbol"

// Create tab navigator
const Tab = createBottomTabNavigator()

// Create storage adapter instances
const asyncStorageAdapter = new AsyncStorageAdapter()
const contractServiceStorage = new MobileContractServiceStorage("testnet")

// Mock hooks for React Native
const useWindowDimensions = () => ({ width: 375, height: 812 })
const useThemeSystem = () => ({ theme: "light", setTheme: () => {} })

// Inner component that initializes PXE
function AppInner() {
  const { storageAdapter } = useStorageContext()
  // const { currentNetwork, initializePXE, setPXE } = useAztecContext()
  const { currentNetwork, initializePXE } = useAztecContext()

  useEffect(() => {
    const initPXE = async () => {
      if (currentNetwork !== null) {
        console.log("🔧 [App.tsx] Initializing PXE with native prover and SQLite store...")

        // Create React Native native prover for efficient proof generation
        const simulator = new NativeACVMSimulator()
        const prover = new BBRNPrivateKernelProver(simulator)

        // Create SQLite store for React Native (replaces IndexedDB which doesn't exist in RN)
        const storeLogger = createLogger("pxe:store:sqlite")
        const store = await createStore(
          "pxe_data",
          { dataDirectory: currentNetwork.name },
          storeLogger,
        )

        await initializePXE(prover, store)
        console.log("✅ [App.tsx] PXE initialized with native prover and SQLite store")
      }
    }
    initPXE()
  }, [currentNetwork])

  if (!storageAdapter) {
    return null
  }

  return (
    <ObsidionAppProvider
      registryUrl={EMAIL_REGISTRY_URL}
      googleClientId={""}
      useAuthenticator={useAuthenticator}
      useCommunicator={useCommunicator}
    >
      <NavigationContainer>
        <Tab.Navigator
          screenOptions={{
            headerShown: false,
            tabBarStyle: {
              backgroundColor: "#111534",
              borderTopColor: "#1e2348",
            },
            tabBarActiveTintColor: "#60a5fa",
            tabBarInactiveTintColor: "#9ca3af",
          }}
        >
          <Tab.Screen
            name="Home"
            component={HomeScreen}
            options={{
              tabBarIcon: ({ color }) => <IconSymbol name="house.fill" size={28} color={color} />,
            }}
          />
          <Tab.Screen
            name="Account"
            component={AccountScreen}
            options={{
              tabBarIcon: ({ color }) => <IconSymbol name="person.fill" size={28} color={color} />,
            }}
          />
          <Tab.Screen
            name="Explore"
            component={ExploreScreen}
            options={{
              tabBarIcon: ({ color }) => (
                <IconSymbol name="paperplane.fill" size={28} color={color} />
              ),
            }}
          />
        </Tab.Navigator>
        <StatusBar style="light" />
      </NavigationContainer>
    </ObsidionAppProvider>
  )
}

export default function App() {
  console.log("🚀 [App.tsx] App starting...")
  try {
    const envValue = "production"
    const useHardcodedArtifact = process.env.USE_HARDCODED_ARTIFACT === "true"
    const useLocalArtifactForToken = process.env.USE_LOCAL_ARTIFACT_FOR_TOKEN === "true"

    return (
      <ObsidionCoreProvider
        env={envValue || "development"}
        storageAdapter={asyncStorageAdapter}
        contractServiceStorage={contractServiceStorage}
        useHardcodedArtifact={useHardcodedArtifact}
        useLocalArtifactForToken={useLocalArtifactForToken}
        useWindowDimensions={useWindowDimensions}
        useThemeSystem={useThemeSystem}
      >
        <AppInner />
      </ObsidionCoreProvider>
    )
  } catch (error) {
    console.error("❌ [App.tsx] Initialization error:", error)
    return null
  }
}
