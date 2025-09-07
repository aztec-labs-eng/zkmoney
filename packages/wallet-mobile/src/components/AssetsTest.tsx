import React from "react"
import { View, Text, StyleSheet, Image } from "react-native"
import { obsidionLogoDark, walletLogo } from "@obsidion/front-core"

export const AssetsTest = () => {
  return (
    <View style={styles.container}>
      <Text style={styles.title}>Assets Test</Text>

      <View style={styles.section}>
        <Text style={styles.label}>Obsidion Logo (Dark):</Text>
        <View style={styles.imageContainer}>
          {obsidionLogoDark ? (
            <Image source={obsidionLogoDark} style={styles.logo} resizeMode="contain" />
          ) : (
            <Text style={styles.error}>❌ Failed to load</Text>
          )}
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>Wallet Logo:</Text>
        <View style={styles.imageContainer}>
          {walletLogo ? (
            <Image source={walletLogo} style={styles.logo} resizeMode="contain" />
          ) : (
            <Text style={styles.error}>❌ Failed to load</Text>
          )}
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>Asset Types:</Text>
        <Text style={styles.text}>obsidionLogoDark: {typeof obsidionLogoDark}</Text>
        <Text style={styles.text}>walletLogo: {typeof walletLogo}</Text>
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
  imageContainer: {
    alignItems: "center",
    padding: 10,
    backgroundColor: "#f8f9fa",
    borderRadius: 5,
    minHeight: 80,
    justifyContent: "center",
  },
  logo: {
    width: 150,
    height: 60,
  },
  text: {
    fontSize: 12,
    color: "#333",
    marginBottom: 2,
  },
  error: {
    color: "#ff6b6b",
    fontSize: 14,
  },
})
