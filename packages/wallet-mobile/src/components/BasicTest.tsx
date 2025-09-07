import React, { useState } from "react"
import { View, Text, StyleSheet, Button, Alert } from "react-native"

export const BasicTest = () => {
  const [count, setCount] = useState(0)

  const handlePress = () => {
    setCount(count + 1)
    Alert.alert("Success!", `Button pressed ${count + 1} times`)
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Basic React Native Test</Text>

      <View style={styles.section}>
        <Text style={styles.text}>✅ React Native Components Working</Text>
        <Text style={styles.text}>✅ State Management Working</Text>
        <Text style={styles.text}>✅ Event Handling Working</Text>
        <Text style={styles.text}>✅ Styling Working</Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>Counter: {count}</Text>
        <Button title="Test Button" onPress={handlePress} />
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Environment Info</Text>
        <Text style={styles.text}>Platform: React Native</Text>
        <Text style={styles.text}>Bundler: Metro</Text>
        <Text style={styles.text}>Framework: Expo</Text>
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
  sectionTitle: {
    fontSize: 16,
    fontWeight: "600",
    color: "#444",
    marginBottom: 8,
  },
  label: {
    fontSize: 16,
    fontWeight: "600",
    color: "#333",
    marginBottom: 10,
    textAlign: "center",
  },
  text: {
    fontSize: 14,
    color: "#333",
    marginBottom: 3,
  },
})
