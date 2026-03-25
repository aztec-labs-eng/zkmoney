// ============================================================================
// CRITICAL: Polyfills are loaded in index.ts BEFORE this file
// ============================================================================

import React, { useEffect, useState } from "react"
import { View, Text, StyleSheet, ActivityIndicator } from "react-native"
import { SafeAreaProvider } from "react-native-safe-area-context"
import { NavigationContainer } from "@react-navigation/native"
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs"
import { StatusBar } from "expo-status-bar"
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

import { AsyncStorageAdapter, MobileContractServiceStorage } from "./src/backend"
import { useAuthenticator } from "./src/hooks"
import { HomeScreen } from "./src/screens/HomeScreen"
import { ActivityScreen } from "./src/screens/ActivityScreen"
import { AccessGateScreen } from "./src/screens/AccessGateScreen"
import { IconSymbol } from "./src/components/ui/icon-symbol"

const Tab = createBottomTabNavigator()

const asyncStorageAdapter = new AsyncStorageAdapter()
const contractServiceStorage = new MobileContractServiceStorage("testnet")

const useWindowDimensions = () => ({ width: 375, height: 812 })
const useThemeSystem = () => ({ theme: "light", setTheme: () => {} })

function AppInner() {
  const { storageAdapter } = useStorageContext()
  const { currentNetwork, initializePXE } = useAztecContext()
  const [pxeInitializing, setPxeInitializing] = useState(false)
  const [pxeError, setPxeError] = useState<string | null>(null)

  useEffect(() => {
    const initPXE = async () => {
      if (currentNetwork !== null) {
        setPxeInitializing(true)
        setPxeError(null)
        try {
          console.log("[App.tsx] Initializing PXE...")
          const simulator = new ACVMRNSimulator()
          const prover = new BBRNPrivateKernelProver(simulator)
          const storeLogger = createLogger("pxe:store:sqlite")
          const store = await createStore(
            "pxe_data",
            { dataDirectory: currentNetwork.name },
            storeLogger,
          )
          await initializePXE(prover, store, simulator)
          console.log("[App.tsx] PXE initialized")
        } catch (error) {
          console.error("[App.tsx] PXE init failed:", error)
          setPxeError(error instanceof Error ? error.message : "PXE initialization failed")
        } finally {
          setPxeInitializing(false)
        }
      }
    }
    initPXE()
  }, [currentNetwork])

  if (!storageAdapter || pxeInitializing) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color="#5b5fc7" />
        <Text style={styles.loadingText}>
          {pxeInitializing ? "Initializing wallet..." : "Loading..."}
        </Text>
      </View>
    )
  }

  if (pxeError) {
    return (
      <View style={styles.loadingContainer}>
        <Text style={styles.errorText}>Failed to initialize wallet</Text>
        <Text style={styles.errorDetail}>{pxeError}</Text>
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
      <NavigationContainer>
        <Tab.Navigator
          screenOptions={{
            headerShown: false,
            tabBarStyle: {
              backgroundColor: "#111534",
              borderTopColor: "#1e2348",
              height: 90,
              paddingBottom: 24,
              paddingTop: 8,
            },
            tabBarLabelStyle: {
              fontSize: 13,
              fontWeight: "500",
            },
            tabBarIconStyle: {
              marginBottom: 2,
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
            name="Activity"
            component={ActivityScreen}
            options={{
              tabBarIcon: ({ color }) => <IconSymbol name="clock.fill" size={28} color={color} />,
            }}
          />
        </Tab.Navigator>
        <StatusBar style="light" />
      </NavigationContainer>
    </ObsidionAppProvider>
  )
}

export default function App() {
  console.log("[App.tsx] App starting...")
  // const [authenticated, setAuthenticated] = useState(false)

  try {
    const envValue = "production"

    const contractServiceOptions = {
      useHardcodedArtifact: true,
      useLocalArtifactForToken: true,
      addressRegistryURL: ADDRESS_REGISTRY_URL,
    }

    // if (!authenticated) {
    //   return (
    //     <SafeAreaProvider>
    //      {/* <AccessGateScreen onAuthenticated={() => setAuthenticated(true)} /> */}
    //     </SafeAreaProvider>
    //   )
    // }

    return (
      <SafeAreaProvider>
        <ObsidionCoreProvider
          env={envValue || "development"}
          storageAdapter={asyncStorageAdapter}
          contractServiceStorage={contractServiceStorage}
          contractServiceOptions={contractServiceOptions}
          useWindowDimensions={useWindowDimensions}
          useThemeSystem={useThemeSystem}
        >
          <AppInner />
        </ObsidionCoreProvider>
      </SafeAreaProvider>
    )
  } catch (error) {
    console.error("[App.tsx] Initialization error:", error)
    return null
  }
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
    fontFamily: "Inter",
  },
  errorText: {
    color: "#ff4444",
    fontSize: 18,
    fontFamily: "Inter",
    fontWeight: "600",
  },
  errorDetail: {
    color: "#9ca3af",
    fontSize: 14,
    fontFamily: "Inter",
    textAlign: "center",
    paddingHorizontal: 32,
  },
})
