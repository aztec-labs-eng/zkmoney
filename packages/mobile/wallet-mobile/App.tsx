// ============================================================================
// CRITICAL: INITIALIZATION ORDER MATTERS!
// ============================================================================
// 1. Load polyfills first (Buffer, crypto, etc.)
import "./src/polyfills"

// 2. Apply schema validation fix BEFORE any @aztec imports
//    This MUST run before any code that uses ContractArtifactSchema
import { verifySchemaFixApplied } from "./src/patches/schemaFix"

// 3. Verify the patch was applied successfully
console.log("🔍 [App.tsx] Verifying schema fix is applied...")
verifySchemaFixApplied()
console.log("✅ [App.tsx] Schema fix verified - safe to proceed with app initialization")
// ============================================================================

// Silence circular dependency warnings at runtime
const silenceRuntimeWarnings = () => {
  if (typeof window !== "undefined" && window.console) {
    const originalWarn = window.console.warn
    const originalError = window.console.error
    // const originalLog = window.console.log

    window.console.warn = (...args) => {
      const message = args.join(" ")
      if (message.includes("Require cycle:") || message.includes("require cycles are allowed")) {
        return
      }
      originalWarn.apply(window.console, args)
    }

    window.console.error = (...args) => {
      const message = args.join(" ")
      if (message.includes("Require cycle:") || message.includes("require cycles are allowed")) {
        return
      }
      originalError.apply(window.console, args)
    }
  }

  // Also override global console for React Native
  const originalWarn = console.warn
  const originalError = console.error
  // const originalLog = console.log

  console.warn = (...args) => {
    const message = args.join(" ")
    if (message.includes("Require cycle:") || message.includes("require cycles are allowed")) {
      return
    }
    originalWarn.apply(console, args)
  }

  console.error = (...args) => {
    const message = args.join(" ")
    if (message.includes("Require cycle:") || message.includes("require cycles are allowed")) {
      return
    }
    originalError.apply(console, args)
  }
}

// Apply immediately
silenceRuntimeWarnings()

import React, { useEffect } from "react"
import { EMAIL_REGISTRY_URL } from "@obsidion/sdk"

// Import front-core providers
import {
  NetworkStorage,
  ObsidionCoreProvider,
  ObsidionAppProvider,
  useAztecContext,
  useStorageContext,
} from "@obsidion/front-core"

// Import our React Native storage provider and components
import { AsyncStorageAdapter, MobileContractServiceStorage } from "./src/backend"
import { testKVStore } from "./test-kv-store"

// Import SQLite for PXE storage
// import { open } from "@op-engineering/op-sqlite"
// import { initializeSQLiteNative, createStore } from "@aztec/kv-store/sqlite"
// import { createLogger } from "@aztec/foundation/log"
// import { PXE_DATA_SCHEMA_VERSION } from "@aztec/pxe/storage"

// Initialize SQLite native module for kv-store
// initializeSQLiteNative(open)

// Create the storage adapter instances
const asyncStorageAdapter = new AsyncStorageAdapter()
const contractServiceStorage = new MobileContractServiceStorage("testnet")
import { MainPage } from "./src/components"
import { useAuthenticator, useCommunicator } from "./src/hooks"
import { testACVM } from "./test-acvm"
import { testSimulation } from "./test-simulation"
import { createAztecNodeClient } from "@aztec/aztec.js"

// Mock hooks for React Native (we'll implement these properly later)
const useWindowDimensions = () => ({ width: 375, height: 812 })
const useThemeSystem = () => ({ theme: "light", setTheme: () => {} })

// Inner app component that uses storage context
function AppInner() {
  console.log("AppInner...")
  const { storageAdapter } = useStorageContext()
  // console.log("storageAdapter", storageAdapter)

  const { currentNetwork, initializePXE, setPXE } = useAztecContext()
  // console.log("currentNetwork", currentNetwork)

  useEffect(() => {
    const initPXE = async () => {
      // ============================================================================
      // TEMPORARY: Test kv-store directly before initializing PXE
      // ============================================================================
      // console.log("🧪 Running kv-store tests before PXE initialization...")

      // await testKVStore()
      // console.log("🧪 kv-store tests complete, skipping PXE initialization for now")
      // return // Exit early to skip PXE initialization
      // ============================================================================

      // const network = await NetworkStorage.get().getNetwork()
      // console.log("network", network)

      if (currentNetwork !== null) {
        // Create SQLite store for PXE if we're creating a local PXE (no pxeUrl)

        // // Test ACVM
        // await testACVM()
        // return

        // console.log("Creating SQLite store for PXE...")
        // const storeLogger = createLogger("pxe:data:sqlite")
        // const store = await createStore(
        //   currentNetwork.name,
        //   PXE_DATA_SCHEMA_VERSION,
        //   { dataDirectory: currentNetwork.name, dataStoreMapSizeKB: 128 * 1024 * 1024 },
        //   storeLogger,
        // )
        // console.log("SQLite store created")

        // const pxe = await initializePXE(store)
        const pxe = await initializePXE()
        if (pxe) {
          setPXE(pxe)

          // const node = createAztecNodeClient(currentNetwork.nodeUrl)
          // await testSimulation(pxe, node)
        }

        //   // try {
        //   // await initializePXE(store)
        //   // } catch (error) {
        //   //   console.error("Error initializing PXE", error)
        //   //   console.error("Stack trace:", error.error)
        //   //   console.error("Stack trace:", error.stack) // ADD THIS
        //   //   console.error("Error namestack)")
        //   //   console.error("Error name:", error.name)
        //   //   console.error("Error message:", error.name)
        //   //   console.error("Error message:", error.message)
        //   // }
      }
    }
    initPXE()
  }, [currentNetwork])

  return storageAdapter ? (
    <ObsidionAppProvider
      registryUrl={EMAIL_REGISTRY_URL}
      googleClientId={""}
      useAuthenticator={useAuthenticator}
      useCommunicator={useCommunicator}
    >
      <MainPage />
    </ObsidionAppProvider>
  ) : null
}

export default function App() {
  console.log("App...")

  try {
    console.log("process.env.ENV", process.env.ENV)
    console.log("process.env.USE_HARDCODED_ARTIFACT", process.env.USE_HARDCODED_ARTIFACT)
    console.log(
      "process.env.USE_LOCAL_ARTIFACT_FOR_TOKEN",
      process.env.USE_LOCAL_ARTIFACT_FOR_TOKEN,
    )

    console.log("Creating storage adapters...")
    // const envValue = process.env.ENV
    const envValue = "production"
    console.log("env value:", envValue, typeof envValue)

    const useHardcodedArtifact = process.env.USE_HARDCODED_ARTIFACT === "true"
    const useLocalArtifactForToken = process.env.USE_LOCAL_ARTIFACT_FOR_TOKEN === "true"

    console.log("useHardcodedArtifact:", useHardcodedArtifact)
    console.log("useLocalArtifactForToken:", useLocalArtifactForToken)

    console.log("About to render ObsidionCoreProvider...")

    // Add error boundary to catch initialization errors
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
    console.error("App initialization error:", error)
    return null
  }
}
