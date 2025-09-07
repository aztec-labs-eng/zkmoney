import React, { useEffect, useState } from "react"
import { View, Text, Button, StyleSheet, Alert } from "react-native"
import { useStorageContextNative } from "../contexts/StorageProviderNative"

export const StorageTest = () => {
  const { storageAdapter } = useStorageContextNative()
  const [testValue, setTestValue] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)

  const testKey = "mobile-wallet-test-key"

  const handleSaveTest = async () => {
    if (!storageAdapter) {
      Alert.alert("Error", "Storage adapter not available")
      return
    }

    setIsLoading(true)
    try {
      const timestamp = new Date().toISOString()
      await storageAdapter.setItem(testKey, `Test value saved at ${timestamp}`)
      Alert.alert("Success", "Test value saved to AsyncStorage!")
      await loadTestValue()
    } catch (error) {
      Alert.alert("Error", `Failed to save: ${error}`)
    } finally {
      setIsLoading(false)
    }
  }

  const loadTestValue = async () => {
    if (!storageAdapter) return

    setIsLoading(true)
    try {
      const value = await storageAdapter.getItem(testKey)
      setTestValue(value)
    } catch (error) {
      Alert.alert("Error", `Failed to load: ${error}`)
    } finally {
      setIsLoading(false)
    }
  }

  const handleClearTest = async () => {
    if (!storageAdapter) {
      Alert.alert("Error", "Storage adapter not available")
      return
    }

    setIsLoading(true)
    try {
      await storageAdapter.removeItem(testKey)
      setTestValue(null)
      Alert.alert("Success", "Test value cleared!")
    } catch (error) {
      Alert.alert("Error", `Failed to clear: ${error}`)
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    if (storageAdapter) {
      loadTestValue()
    }
  }, [storageAdapter])

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Storage Test</Text>

      <View style={styles.section}>
        <Text style={styles.label}>Current stored value:</Text>
        <Text style={styles.value}>
          {isLoading ? "Loading..." : testValue || "No value stored"}
        </Text>
      </View>

      <View style={styles.buttonContainer}>
        <Button
          title="Save Test Value"
          onPress={handleSaveTest}
          disabled={!storageAdapter || isLoading}
        />
      </View>

      <View style={styles.buttonContainer}>
        <Button
          title="Reload Value"
          onPress={loadTestValue}
          disabled={!storageAdapter || isLoading}
        />
      </View>

      <View style={styles.buttonContainer}>
        <Button
          title="Clear Value"
          onPress={handleClearTest}
          disabled={!storageAdapter || isLoading}
          color="#ff6b6b"
        />
      </View>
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
  label: {
    fontSize: 14,
    fontWeight: "600",
    color: "#666",
    marginBottom: 5,
  },
  value: {
    fontSize: 14,
    color: "#333",
    padding: 10,
    backgroundColor: "#f8f9fa",
    borderRadius: 5,
    minHeight: 40,
  },
  buttonContainer: {
    marginVertical: 5,
  },
})
