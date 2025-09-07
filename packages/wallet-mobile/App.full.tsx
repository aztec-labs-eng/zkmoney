import "./src/polyfills"

import React from "react"
import { StatusBar } from "expo-status-bar"
import { StyleSheet, Text, View, ScrollView, SafeAreaView } from "react-native"

// Import front-core providers
import { ObsidionCoreProvider } from "@obsidion/front-core"

// Import our React Native storage provider and components
import {
  StorageProviderNative,
  useStorageContextNative,
} from "./src/contexts/StorageProviderNative"
import { StorageTest } from "./src/components/StorageTest"
import { AssetsTest } from "./src/components/AssetsTest"
import { DiagnosticsTest } from "./src/components/DiagnosticsTest"

// Mock hooks for React Native (we'll implement these properly later)
const useWindowDimensions = () => ({ width: 375, height: 812 })
const useThemeSystem = () => ({ theme: "light", setTheme: () => {} })

// Main wallet content component
function WalletContent() {
  const { storageAdapter } = useStorageContextNative()

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <Text style={styles.title}>Obsidion Mobile Wallet</Text>
        <Text style={styles.subtitle}>Testing Front-Core Business Logic</Text>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Status</Text>
          <Text style={styles.text}>✅ Front-Core Loaded</Text>
          <Text style={styles.text}>✅ AsyncStorage Adapter Ready</Text>
          <Text style={styles.text}>✅ Polyfills Loaded</Text>
          <Text style={styles.text}>
            {storageAdapter ? "✅ Storage Context Active" : "❌ Storage Context Missing"}
          </Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Configuration</Text>
          <Text style={styles.text}>• Environment: Development</Text>
          <Text style={styles.text}>• Platform: React Native</Text>
          <Text style={styles.text}>• Storage: AsyncStorage</Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Next Steps</Text>
          <Text style={styles.text}>• Test account creation</Text>
          <Text style={styles.text}>• Test storage persistence</Text>
          <Text style={styles.text}>• Test network connectivity</Text>
          <Text style={styles.text}>• Test Aztec.js compatibility</Text>
        </View>

        <DiagnosticsTest />

        <StorageTest />

        <AssetsTest />
      </ScrollView>
      <StatusBar style="auto" />
    </SafeAreaView>
  )
}

// Inner app component that uses storage context
function AppInner() {
  return <WalletContent />
}

export default function App() {
  return (
    <StorageProviderNative env="development">
      <ObsidionCoreProvider
        env="development"
        useHardcodedArtifact={true}
        useLocalArtifactForToken={true}
        useWindowDimensions={useWindowDimensions}
        useThemeSystem={useThemeSystem}
      >
        <AppInner />
      </ObsidionCoreProvider>
    </StorageProviderNative>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#f5f5f5",
  },
  scrollContent: {
    flexGrow: 1,
    padding: 20,
  },
  title: {
    fontSize: 24,
    fontWeight: "bold",
    textAlign: "center",
    marginBottom: 8,
    color: "#333",
  },
  subtitle: {
    fontSize: 16,
    textAlign: "center",
    marginBottom: 30,
    color: "#666",
  },
  section: {
    backgroundColor: "white",
    padding: 20,
    borderRadius: 10,
    marginBottom: 20,
    shadowColor: "#000",
    shadowOffset: {
      width: 0,
      height: 2,
    },
    shadowOpacity: 0.1,
    shadowRadius: 3.84,
    elevation: 5,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: "bold",
    marginBottom: 10,
    color: "#333",
  },
  text: {
    fontSize: 14,
    marginBottom: 5,
    color: "#555",
  },
})
