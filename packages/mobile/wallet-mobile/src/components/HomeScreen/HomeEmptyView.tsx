import React, { useState } from "react"
import { View, Image, StyleSheet, Dimensions, Text, Alert } from "react-native"
import { PrimaryButton, InfoBanner, SpinningLoader } from "@/components/ui"
import { useAccountContext } from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"

export const HomeEmptyView = () => {
  const { createAccount, setObsidionAccount } = useAccountContext()
  const [creatingAccount, setCreatingAccount] = useState(false)
  const [accountStatus, setAccountStatus] = useState("")

  const handleCreateAccount = async () => {
    if (creatingAccount) return

    try {
      setCreatingAccount(true)
      setAccountStatus("Initializing account...")

      const newAccount = await createAccount(
        false, // isImport
        AUTH_TYPE.DEV, // authType - using dev mode for mobile
        setAccountStatus, // updateStatus callback
        "Mobile Account", // accountName
      )

      setAccountStatus("")
      setObsidionAccount(newAccount)
      // Navigation will happen automatically via useEffect in index.tsx
    } catch (error) {
      console.error("Failed to create account:", error)
      setAccountStatus("")
      Alert.alert(
        "Error",
        `Failed to create account: ${error instanceof Error ? error.message : "Unknown error"}`,
        [{ text: "OK" }],
      )
    } finally {
      setCreatingAccount(false)
    }
  }

  const handleImportWallet = () => {
    Alert.alert("Import Wallet", "Wallet import functionality will be available soon.", [
      { text: "OK" },
    ])
  }

  return (
    <View style={styles.container}>
      {creatingAccount ? (
        <>
          <View style={styles.loadingContainer}>
            <SpinningLoader />
            <Text style={styles.title}>{accountStatus || "Creating Account..."}</Text>
          </View>
        </>
      ) : (
        <>
          <View style={styles.content}>
            <Image
              source={require("@/assets/images/me/obsidion-logo.png")}
              style={styles.logo}
              resizeMode="contain"
            />
            <Text style={styles.title}>Obsidion Wallet</Text>
            <InfoBanner message="Account creation is only currently available in Developer Mode." />
          </View>

          <View style={styles.bottomSection}>
            <View style={styles.buttonWrapper}>
              <PrimaryButton text="Create Account" primary onPress={handleCreateAccount} />
              <PrimaryButton text="Import Wallet" primary={false} onPress={handleImportWallet} />
            </View>
          </View>
        </>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#111534",
    paddingBottom: 24,
    paddingHorizontal: 16,
  },
  title: {
    paddingVertical: 32,
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 24,
    color: "#efefef",
    lineHeight: 32,
  },
  loadingContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  content: {
    flex: 6,
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  logo: {
    width: Dimensions.get("window").width * 0.75,
    height: 185,
    marginTop: 60,
  },
  bottomSection: {
    justifyContent: "center",
    paddingBottom: 12,
  },
  buttonWrapper: {
    gap: 10,
  },
})
