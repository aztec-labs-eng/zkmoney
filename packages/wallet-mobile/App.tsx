import "./src/polyfills"
import "./global.css"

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
import { StyleSheet } from "react-native"
import { EMAIL_REGISTRY_URL, GOOGLE_CLIENT_ID } from "@obsidion/sdk"

// Import front-core providers
import {
  NetworkStorage,
  ObsidionCoreProvider,
  ObsidionAppProvider,
  useAztecContext,
  useStorageContext,
} from "@obsidion/front-core"

// Import our React Native storage provider and components
import { AsyncStorageAdapter } from "./src/adapters"

// Create the storage adapter instance
const asyncStorageAdapter = new AsyncStorageAdapter()
import { MainPage } from "./src/components"
import { useAuthenticator, useCommunicator } from "./src/hooks"

// Mock hooks for React Native (we'll implement these properly later)
const useWindowDimensions = () => ({ width: 375, height: 812 })
const useThemeSystem = () => ({ theme: "light", setTheme: () => {} })

// Inner app component that uses storage context
function AppInner() {
  console.log("AppInner...")
  const { storageAdapter } = useStorageContext()
  console.log("storageAdapter", storageAdapter)

  const { currentNetwork, initializePXE, setPXE } = useAztecContext()
  console.log("currentNetwork", currentNetwork)

  useEffect(() => {
    const initPXE = async () => {
      if (currentNetwork !== null) {
        if (currentNetwork.pxeUrl === "") {
          let currentNetworkCopy = currentNetwork
          currentNetworkCopy.pxeUrl = "http://localhost:8081"
          await NetworkStorage.get().updateNetwork(currentNetworkCopy.name, currentNetworkCopy)
        }

        const pxe = await initializePXE()
        if (pxe) {
          setPXE(pxe)
        }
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
  console.log("process.env.ENV", process.env.ENV)
  console.log("process.env.USE_HARDCODED_ARTIFACT", process.env.USE_HARDCODED_ARTIFACT)
  console.log("process.env.USE_LOCAL_ARTIFACT_FOR_TOKEN", process.env.USE_LOCAL_ARTIFACT_FOR_TOKEN)
  return (
    <ObsidionCoreProvider
      env={process.env.ENV}
      storageAdapter={asyncStorageAdapter}
      useHardcodedArtifact={process.env.USE_HARDCODED_ARTIFACT === "true"}
      useLocalArtifactForToken={process.env.USE_LOCAL_ARTIFACT_FOR_TOKEN === "true"}
      useWindowDimensions={useWindowDimensions}
      useThemeSystem={useThemeSystem}
    >
      <AppInner />
    </ObsidionCoreProvider>
  )
}
