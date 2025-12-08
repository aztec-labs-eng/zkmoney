import React, { useState } from "react"
import { View, Image, StyleSheet, Dimensions, Text, Alert, TouchableOpacity } from "react-native"
import { PrimaryButton, InfoBanner, SpinningLoader } from "@/components/ui"
import { useAccountContext, useAztecContext } from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import { SecureKeys } from "@obsidion/react-native-keys"
import AsyncStorage from "@react-native-async-storage/async-storage"
import RNFS from "react-native-fs"

export const HomeEmptyView = () => {
  const { obsidionWallet } = useAztecContext()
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
        AUTH_TYPE.ECDSA_R256, // authType - using dev mode for mobile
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

  const handleResetKeys = () => {
    Alert.alert(
      "Reset All Data",
      "This will delete:\n• Master Secret Key\n• Signing Key\n• AsyncStorage (accounts, settings)\n• PXE Database\n\nThis action cannot be undone! The app will need to restart.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reset Everything",
          style: "destructive",
          onPress: async () => {
            try {
              const keyAlias = "obsidion_p256_keyyy" // Same as DEFAULT_KEY_ALIAS in EcdsaR256AuthenticatorService
              const results: string[] = []

              // 1. Delete MSK from Keychain
              try {
                const mskDeleted = await SecureKeys.deleteMasterSecret()
                results.push(`MSK: ${mskDeleted ? "✓" : "not found"}`)
                console.log("[ResetKeys] MSK deleted:", mskDeleted)
              } catch (e) {
                results.push("MSK: ✗ error")
                console.error("[ResetKeys] MSK error:", e)
              }

              // 2. Delete signing key from Keychain
              try {
                const keyDeleted = await SecureKeys.deleteKeyPair(keyAlias)
                results.push(`Signing key: ${keyDeleted ? "✓" : "not found"}`)
                console.log("[ResetKeys] Signing key deleted:", keyDeleted)
              } catch (e) {
                results.push("Signing key: ✗ error")
                console.error("[ResetKeys] Signing key error:", e)
              }

              // 3. Clear AsyncStorage
              try {
                await AsyncStorage.clear()
                results.push("AsyncStorage: ✓")
                console.log("[ResetKeys] AsyncStorage cleared")
              } catch (e) {
                results.push("AsyncStorage: ✗ error")
                console.error("[ResetKeys] AsyncStorage error:", e)
              }

              // 4. Delete PXE SQLite database files
              try {
                // We try a couple of likely locations because OP-SQLite can place
                // the DB in either the app Documents or Library directory depending
                // on platform / configuration.
                const candidateDirs = [
                  RNFS.DocumentDirectoryPath,
                  // iOS-only – will be undefined on Android, so we filter falsy values.
                  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
                  // @ts-ignore - RNFS.LibraryDirectoryPath is iOS-only
                  RNFS.LibraryDirectoryPath,
                ].filter(Boolean) as string[]

                let deletedCount = 0

                for (const dir of candidateDirs) {
                  try {
                    console.log("[ResetKeys] Scanning for PXE DB files in:", dir)
                    const files = await RNFS.readDir(dir)

                    for (const file of files) {
                      // Delete SQLite database files (pxe_data, testnet_pxe_data, etc.)
                      const isPxeDbFile =
                        file.name.includes("pxe_data") ||
                        file.name.endsWith(".sqlite") ||
                        (file.name.endsWith(".db") && file.name.includes("pxe"))

                      if (isPxeDbFile) {
                        try {
                          await RNFS.unlink(file.path)
                          console.log("[ResetKeys] Deleted PXE DB file:", file.path)
                          deletedCount++
                        } catch (unlinkError) {
                          console.warn(
                            "[ResetKeys] Failed to delete PXE DB file:",
                            file.path,
                            unlinkError,
                          )
                        }
                      }
                    }
                  } catch (dirError) {
                    console.warn(
                      "[ResetKeys] Failed to scan directory for PXE DB files:",
                      dir,
                      dirError,
                    )
                  }
                }

                if (deletedCount > 0) {
                  results.push(`PXE DB: ✓ (${deletedCount} file${deletedCount === 1 ? "" : "s"})`)
                  console.log("[ResetKeys] PXE database files deleted:", deletedCount)
                } else {
                  results.push("PXE DB: not found")
                  console.log("[ResetKeys] No PXE database files found to delete")
                }
              } catch (e) {
                results.push("PXE DB: ✗ error")
                console.error("[ResetKeys] PXE DB error:", e)
              }

              Alert.alert(
                "Reset Complete",
                `Results:\n${results.join("\n")}\n\nPlease restart the app for changes to take effect.`,
                [{ text: "OK" }],
              )
            } catch (error) {
              console.error("[ResetKeys] Error:", error)
              Alert.alert(
                "Error",
                `Failed to reset: ${error instanceof Error ? error.message : "Unknown error"}`,
                [{ text: "OK" }],
              )
            }
          },
        },
      ],
    )
  }

  return (
    <View style={styles.container}>
      {!obsidionWallet ? (
        <View style={styles.loadingContainer}>
          <Text style={styles.title}>Loading Obsidion Wallet...</Text>
          <SpinningLoader />
        </View>
      ) : (
        <>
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
                <Image source={{ uri: "wallet-logo" }} style={styles.logo} resizeMode="contain" />
                <Text style={styles.title}>Obsidion Wallet</Text>
                <InfoBanner message="Account creation is only currently available in Developer Mode." />
              </View>

              <View style={styles.bottomSection}>
                <View style={styles.buttonWrapper}>
                  <PrimaryButton text="Create Account" primary onPress={handleCreateAccount} />
                  <PrimaryButton
                    text="Import Wallet"
                    primary={false}
                    onPress={handleImportWallet}
                  />
                </View>

                {/* Debug button - remove in production */}
                {/* {__DEV__ && ( */}
                <TouchableOpacity style={styles.debugButton} onPress={handleResetKeys}>
                  <Text style={styles.debugButtonText}>🔧 Reset All Data (Debug)</Text>
                </TouchableOpacity>
                {/* )} */}
              </View>
            </>
          )}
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
  debugButton: {
    marginTop: 20,
    padding: 12,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#ff6b6b",
    borderRadius: 8,
    borderStyle: "dashed",
  },
  debugButtonText: {
    color: "#ff6b6b",
    fontSize: 14,
    fontFamily: "Inter",
  },
})
