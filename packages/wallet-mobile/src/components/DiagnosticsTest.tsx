import React, { useState, useEffect } from "react"
import { View, Text, StyleSheet, Button, Alert } from "react-native"

// Type declaration for global object
declare const global: any

export const DiagnosticsTest = () => {
  const [diagnostics, setDiagnostics] = useState<Record<string, any>>({})
  const [loading, setLoading] = useState(false)

  const runDiagnostics = async () => {
    setLoading(true)
    const results: Record<string, any> = {}

    try {
      // Test basic globals
      results.globalAvailable = typeof global !== "undefined"
      results.bufferAvailable = typeof global?.Buffer !== "undefined"
      results.processAvailable = typeof global?.process !== "undefined"
      results.cryptoAvailable = typeof global?.crypto !== "undefined"

      // Test front-core imports
      try {
        const frontCore = await import("@obsidion/front-core")
        results.frontCoreImport = "✅ Success"
        results.frontCoreExports = Object.keys(frontCore).length
      } catch (error) {
        results.frontCoreImport = `❌ Error: ${error}`
      }

      // Test SDK import (optional)
      try {
        // Use dynamic import to avoid TypeScript module resolution issues
        const sdk = await import("@obsidion/sdk" as any)
        results.sdkImport = "✅ Success"
        results.sdkExports = Object.keys(sdk).length
      } catch (error) {
        results.sdkImport = `❌ Error: ${error}`
      }

      // Test React Native specific APIs
      results.asyncStorageAvailable = !!require("@react-native-async-storage/async-storage")
      results.netInfoAvailable = !!require("@react-native-community/netinfo")

      setDiagnostics(results)
    } catch (error) {
      Alert.alert("Diagnostics Error", String(error))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    runDiagnostics()
  }, [])

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Diagnostics</Text>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Global Polyfills</Text>
        <Text style={styles.text}>Global: {diagnostics.globalAvailable ? "✅" : "❌"}</Text>
        <Text style={styles.text}>Buffer: {diagnostics.bufferAvailable ? "✅" : "❌"}</Text>
        <Text style={styles.text}>Process: {diagnostics.processAvailable ? "✅" : "❌"}</Text>
        <Text style={styles.text}>Crypto: {diagnostics.cryptoAvailable ? "✅" : "❌"}</Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Package Imports</Text>
        <Text style={styles.text}>Front-Core: {diagnostics.frontCoreImport || "Testing..."}</Text>
        {diagnostics.frontCoreExports && (
          <Text style={styles.subText}>Exports: {diagnostics.frontCoreExports}</Text>
        )}
        <Text style={styles.text}>SDK: {diagnostics.sdkImport || "Testing..."}</Text>
        {diagnostics.sdkExports && (
          <Text style={styles.subText}>Exports: {diagnostics.sdkExports}</Text>
        )}
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>React Native APIs</Text>
        <Text style={styles.text}>
          AsyncStorage: {diagnostics.asyncStorageAvailable ? "✅" : "❌"}
        </Text>
        <Text style={styles.text}>NetInfo: {diagnostics.netInfoAvailable ? "✅" : "❌"}</Text>
      </View>

      <Button
        title={loading ? "Running..." : "Re-run Diagnostics"}
        onPress={runDiagnostics}
        disabled={loading}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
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
  title: {
    fontSize: 18,
    fontWeight: "bold",
    marginBottom: 15,
    color: "#333",
    textAlign: "center",
  },
  section: {
    marginBottom: 15,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "600",
    color: "#444",
    marginBottom: 8,
  },
  text: {
    fontSize: 14,
    color: "#333",
    marginBottom: 3,
  },
  subText: {
    fontSize: 12,
    color: "#666",
    marginLeft: 10,
    marginBottom: 3,
  },
})
