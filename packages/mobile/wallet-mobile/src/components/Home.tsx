import React, { useEffect, useState } from "react"
import { View, Text, ScrollView, TouchableOpacity, Alert, StyleSheet } from "react-native"
import * as Updates from "expo-updates"
import {
  ASSET_CONSTANTS,
  useAccountContext,
  useAssetContext,
  useFaucet,
} from "@obsidion/front-core"
import { AUTH_TYPE, ContractService, Visibility } from "@obsidion/sdk"
import { CopyButton } from "./CopyButton"
import { Button, Card, Icon, icons } from "./ui"
import { colors, spacing, fontSize, fontWeight, shadows } from "../theme"
import {
  Grumpkin,
  pedersenHash,
  poseidon2Hash,
  poseidon2HashBytes,
  poseidon2HashWithSeparator,
  poseidon2Permutation,
} from "@aztec/foundation/crypto"
import { toBufferBE } from "@aztec/foundation/bigint-buffer"
import { Fq } from "@aztec/foundation/fields"

interface HomeProps {
  isDarkMode: boolean
}

export const Home: React.FC<HomeProps> = ({ isDarkMode }) => {
  const { accountExists, setObsidionAccount, obsidionAccount, createAccount } = useAccountContext()
  const { assets, loadAssets, tokenService } = useAssetContext()
  const { getFaucet } = useFaucet(tokenService)

  const [isCreatingAccount, setIsCreatingAccount] = useState(false)
  const [accountStatus, setAccountStatus] = useState("")
  const [isFaucetLoading, setIsFaucetLoading] = useState(false)
  const [isReloading, setIsReloading] = useState(false)

  const handleReload = async () => {
    if (isReloading) return

    Alert.alert("Reload App", "This will completely reload the app. Continue?", [
      {
        text: "Cancel",
        style: "cancel",
      },
      {
        text: "Reload",
        style: "destructive",
        onPress: async () => {
          try {
            setIsReloading(true)
            console.log("🔄 RELOAD: Reloading app...")

            // In development/Expo Go, use reloadAsync
            if (__DEV__) {
              await Updates.reloadAsync()
            } else {
              // In production, you might want to check for updates first
              const update = await Updates.checkForUpdateAsync()
              if (update.isAvailable) {
                await Updates.fetchUpdateAsync()
              }
              await Updates.reloadAsync()
            }
          } catch (error) {
            console.error("🔄 RELOAD: Failed to reload app:", error)
            Alert.alert(
              "Reload Failed",
              `Failed to reload app: ${error instanceof Error ? error.message : "Unknown error"}`,
              [{ text: "OK" }],
            )
            setIsReloading(false)
          }
        },
      },
    ])
  }

  const handleCreateAccount = async () => {
    if (isCreatingAccount) return

    try {
      setIsCreatingAccount(true)
      setAccountStatus("Creating account...")

      const newAccount = await createAccount(
        false, // isImport
        AUTH_TYPE.DEV, // authType - using dev mode for mobile
        setAccountStatus, // updateStatus callback
        "Mobile Account", // accountName
      )

      setAccountStatus("")
      setObsidionAccount(newAccount)
      Alert.alert("Success", "Account created successfully!", [{ text: "OK" }])

      // Load assets after account creation
      if (newAccount) {
        await loadAssets()
      }
    } catch (error) {
      console.error("Failed to create account:", error)
      setAccountStatus("")
      Alert.alert(
        "Error",
        `Failed to create account: ${error instanceof Error ? error.message : "Unknown error"}`,
        [{ text: "OK" }],
      )
    } finally {
      setIsCreatingAccount(false)
    }
  }

  const handleFaucet = async () => {
    if (!accountExists || isFaucetLoading) return

    try {
      setIsFaucetLoading(true)
      const result = await getFaucet("WETH")

      if (result) {
        Alert.alert("Success", "WETH tokens received from faucet!", [{ text: "OK" }])
        // Reload assets to show updated balance
        const weth = ASSET_CONSTANTS.WETH
        const wethAddr = await ContractService.getInstance().getContractAddress("WETH")
        if (wethAddr) {
          await loadAssets({
            bypassLoadingCheck: true,
            onlyPrivateOrPublic: Visibility.PRIVATE,
            tokensToUpdateBalance: [
              {
                address: wethAddr.toString(),
                symbol: weth.symbol,
                decimals: weth.decimals,
                name: weth.name,
              },
            ],
          })
        }
      } else {
        Alert.alert("Error", "Failed to get tokens from faucet", [{ text: "OK" }])
      }
    } catch (error) {
      console.error("Faucet error:", error)
      Alert.alert(
        "Error",
        `Faucet failed: ${error instanceof Error ? error.message : "Unknown error"}`,
        [{ text: "OK" }],
      )
    } finally {
      setIsFaucetLoading(false)
    }
  }

  useEffect(() => {
    const _loadAssets = async () => {
      const weth = ASSET_CONSTANTS.WETH
      const wethAddr = await ContractService.getInstance().getContractAddress("WETH")

      if (tokenService) {
        if (!obsidionAccount) {
          console.log("No obsidionAccount found in _loadAssets")
          return
        }

        if (tokenService.userWallet.getAddress().equals(obsidionAccount.getAddress())) {
          loadAssets({
            skipLocal: true,
            onlyPrivateOrPublic: Visibility.PRIVATE,
            tokensToUpdateBalance: [
              {
                address: wethAddr?.toString() || "",
                symbol: weth.symbol,
                decimals: weth.decimals,
                name: weth.name,
              },
            ],
          })
        } else {
          // after switch account
          await tokenService.setUserWallet(obsidionAccount)
          loadAssets({
            bypassLoadingCheck: true,
          })
        }
      } else {
        // only after page reload for quick balance display
        loadAssets({
          onlyLocal: true,
          onlyPrivateOrPublic: Visibility.PRIVATE,
          tokensToUpdateBalance: [
            {
              address: wethAddr?.toString() || "",
              symbol: weth.symbol,
              decimals: weth.decimals,
              name: weth.name,
            },
          ],
        })
      }
    }
    _loadAssets()
  }, [tokenService, obsidionAccount])

  // Get WETH asset for display
  const wethAsset = assets?.find((asset) => asset.symbol === "WETH")
  const hasWethBalance =
    wethAsset &&
    (wethAsset.balance > 0 || wethAsset.privateBalance > 0 || wethAsset.publicBalance > 0)

  const hashTest = async () => {
    console.log("hashTest...")
    // const r = await pedersenHash([toBufferBE(1n, 32), toBufferBE(1n, 32)])
    // console.log("pedersenTest result: ", r.toString())
    // 0x07ebfbf4df29888c6cd6dca13d4bb9d1a923013ddbbcbdc3378ab8845463297b

    // const pedersenInput = [1n, 2n, 3n, 0x0a0000000000000000n]
    // const init = [0, 1, 2, 3]
    // const poseidonResult = await poseidon2Hash(init)
    // console.log("poseidonTest result: ", poseidonResult.toString())
    // new Fr(0x0369007aa630f5dfa386641b15416ecb16fb1a6f45b1acb903cb986b221a891cn),
    // new Fr(0x1919fd474b4e2e0f8e0cf8ca98ef285675781cbd31aa4807435385d28e4c02a5n),
    // new Fr(0x0810e7e9a1c236aae4ebff7d3751d9f7346dc443d1de863977d2b81fe8c557f4n),
    // new Fr(0x1f4a188575e29985b6f8ad03afc1f0759488f8835aafb6e19e06160fb64d3d4an),

    // 0x109dc2e0b6bad6e1f2954e9ea0b58462c30257ad3876eae682ed33a22992f427

    // const init = [0, 1, 2, 3]
    // const ret = await poseidon2HashWithSeparator(init, 4)
    // console.log("poseidon2HashWithSeparatorTest result: ", ret.toString())
    // // 0x2de5416a17da2156aaecaad5531b1ae100269a921fdf7ce036e2dea9797feeeb

    // const init = Buffer.from([0, 1, 2, 3])
    // const ret = await poseidon2HashBytes(init)
    // console.log("poseidon2HashBytesTest result: ", ret.toString())
    // // 0x2ca37041562431e9cacdf323385b4264011ace11287f2c2ec694d41ab45da546

    // const grumpkin = new Grumpkin()
    // // add
    // const addRet = await grumpkin.add(Grumpkin.generator, Grumpkin.generator)
    // console.log("grumpkinTest result: ", addRet.toString())
    // // 0x06ce1b0827aafa85ddeb49cdaa36306d19a74caa311e13d46d8bc688cdbffffe1c122f81a3a14964909ede0ba2a6855fc93faf6fa1a788bf467be7e7a43f80ac

    // // mul
    // const mulRet = await grumpkin.mul(Grumpkin.generator, new Fq(1n))
    // console.log("grumpkinTest result: ", mulRet.toString())
    // // 0x00000000000000000000000000000000000000000000000000000000000000010000000000000002cf135e7506a45d632d270d45f1181294833fc48d823f272c
  }

  return (
    <ScrollView
      style={[styles.container, isDarkMode ? styles.containerDark : styles.containerLight]}
      showsVerticalScrollIndicator={false}
    >
      {/* Account Display Section */}
      <Card isDarkMode={isDarkMode}>
        <View style={styles.cardHeader}>
          <Text style={[styles.cardTitle, isDarkMode ? styles.textDark : styles.textLight]}>
            Account
          </Text>
          <View style={styles.buttonGroup}>
            <Button
              variant="secondary"
              size="sm"
              onPress={handleReload}
              disabled={isReloading}
              isDarkMode={isDarkMode}
              style={styles.reloadButton}
            >
              {isReloading ? "🔄" : "🔄 Reload"}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onPress={handleCreateAccount}
              disabled={isCreatingAccount || accountExists}
              isDarkMode={isDarkMode}
              loading={isCreatingAccount}
            >
              {accountExists ? "Account Created" : "+ Create Account"}
            </Button>
          </View>
        </View>

        <View style={styles.infoSection}>
          <View style={styles.infoRow}>
            <Text style={[styles.infoLabel, isDarkMode ? styles.labelDark : styles.labelLight]}>
              Status:
            </Text>
            <Text style={styles.statusText}>
              {accountStatus || (accountExists ? "Account Ready" : "No Account")}
            </Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={[styles.infoLabel, isDarkMode ? styles.labelDark : styles.labelLight]}>
              Address:
            </Text>
            <View style={styles.addressRow}>
              <Text style={[styles.addressText, isDarkMode ? styles.textDark : styles.textLight]}>
                {obsidionAccount
                  ? `${obsidionAccount.getAddress().toString().slice(0, 8)}...${obsidionAccount
                      .getAddress()
                      .toString()
                      .slice(-6)}`
                  : "—"}
              </Text>
              {obsidionAccount && (
                <CopyButton
                  text={obsidionAccount.getAddress().toString()}
                  isDarkMode={isDarkMode}
                />
              )}
            </View>
          </View>
        </View>
      </Card>

      {/* Balance Section */}
      <Card isDarkMode={isDarkMode}>
        <View style={styles.cardHeader}>
          <Text style={[styles.cardTitle, isDarkMode ? styles.textDark : styles.textLight]}>
            Balances
          </Text>
          <Button
            variant="primary"
            size="sm"
            onPress={handleFaucet}
            disabled={!accountExists || isFaucetLoading}
            isDarkMode={isDarkMode}
            loading={isFaucetLoading}
          >
            {isFaucetLoading ? "Getting..." : "🚰 Get WETH"}
          </Button>
        </View>

        <View style={styles.balanceContent}>
          {hasWethBalance ? (
            <View style={styles.balanceDisplay}>
              {/* WETH Balance Display */}
              <View
                style={[
                  styles.assetCard,
                  isDarkMode ? styles.assetCardDark : styles.assetCardLight,
                ]}
              >
                <View style={styles.assetHeader}>
                  <View style={styles.assetInfo}>
                    <Text style={styles.assetIcon}>Ξ</Text>
                    <View>
                      <Text
                        style={[styles.assetName, isDarkMode ? styles.textDark : styles.textLight]}
                      >
                        WETH
                      </Text>
                      <Text
                        style={[
                          styles.assetDescription,
                          isDarkMode ? styles.labelDark : styles.labelLight,
                        ]}
                      >
                        Wrapped Ethereum
                      </Text>
                    </View>
                  </View>
                  <View style={styles.assetBalance}>
                    <Text
                      style={[
                        styles.balanceAmount,
                        isDarkMode ? styles.textDark : styles.textLight,
                      ]}
                    >
                      {wethAsset?.balance.toFixed(4)} WETH
                    </Text>
                    <Text
                      style={[styles.balanceUsd, isDarkMode ? styles.labelDark : styles.labelLight]}
                    >
                      ${((wethAsset?.balance || 0) * (wethAsset?.price || 0)).toFixed(2)}
                    </Text>
                  </View>
                </View>
              </View>
            </View>
          ) : (
            <View style={styles.emptyState}>
              <Text style={styles.emptyIcon}>💰</Text>
              <Text
                style={[
                  styles.emptyTitle,
                  isDarkMode ? styles.emptyTitleDark : styles.emptyTitleLight,
                ]}
              >
                No WETH yet
              </Text>
              <Text
                style={[styles.emptyDescription, isDarkMode ? styles.labelDark : styles.labelLight]}
              >
                {accountExists
                  ? "Tap 'Get WETH' to receive tokens from faucet"
                  : "Create an account to start managing your tokens"}
              </Text>
            </View>
          )}
        </View>
      </Card>

      {/* Quick Actions */}
      <Card isDarkMode={isDarkMode}>
        <Text style={[styles.cardTitle, isDarkMode ? styles.textDark : styles.textLight]}>
          Quick Actions
        </Text>

        <View style={styles.actionsGrid}>
          <TouchableOpacity
            style={[
              styles.actionButton,
              isDarkMode ? styles.actionButtonDark : styles.actionButtonLight,
            ]}
            onPress={hashTest}
          >
            <Text style={styles.actionIcon}>📤</Text>
            <Text
              style={[
                styles.actionText,
                isDarkMode ? styles.actionTextDark : styles.actionTextLight,
              ]}
            >
              Send
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.actionButton,
              isDarkMode ? styles.actionButtonDark : styles.actionButtonLight,
            ]}
          >
            <Text style={styles.actionIcon}>📥</Text>
            <Text
              style={[
                styles.actionText,
                isDarkMode ? styles.actionTextDark : styles.actionTextLight,
              ]}
            >
              Receive
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.actionButton,
              isDarkMode ? styles.actionButtonDark : styles.actionButtonLight,
            ]}
          >
            <Text style={styles.actionIcon}>📧</Text>
            <Text
              style={[
                styles.actionText,
                isDarkMode ? styles.actionTextDark : styles.actionTextLight,
              ]}
            >
              Email Pay
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.actionButton,
              isDarkMode ? styles.actionButtonDark : styles.actionButtonLight,
            ]}
          >
            <Text style={styles.actionIcon}>🔄</Text>
            <Text
              style={[
                styles.actionText,
                isDarkMode ? styles.actionTextDark : styles.actionTextLight,
              ]}
            >
              Bridge
            </Text>
          </TouchableOpacity>
        </View>
      </Card>

      {/* Recent Activity */}
      <Card isDarkMode={isDarkMode}>
        <Text style={[styles.cardTitle, isDarkMode ? styles.textDark : styles.textLight]}>
          Recent Activity
        </Text>

        <View style={styles.emptyState}>
          <Text style={styles.emptyIcon}>📝</Text>
          <Text
            style={[styles.emptyTitle, isDarkMode ? styles.emptyTitleDark : styles.emptyTitleLight]}
          >
            No transactions yet
          </Text>
          <Text
            style={[styles.emptyDescription, isDarkMode ? styles.labelDark : styles.labelLight]}
          >
            Your transaction history will appear here
          </Text>
        </View>
      </Card>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  containerLight: {
    backgroundColor: colors.light.background,
  },
  containerDark: {
    backgroundColor: colors.dark.background,
  },

  // Card styles
  cardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: spacing.lg,
  },
  cardTitle: {
    fontSize: fontSize.xl,
    fontWeight: fontWeight.bold,
  },
  textLight: {
    color: colors.light.text,
  },
  textDark: {
    color: colors.dark.text,
  },

  // Button group
  buttonGroup: {
    flexDirection: "row",
    gap: spacing.sm,
  },
  reloadButton: {
    marginRight: spacing.xs,
  },

  // Info section
  infoSection: {
    gap: spacing.md,
  },
  infoRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  infoLabel: {
    fontSize: fontSize.base,
    fontWeight: fontWeight.medium,
  },
  labelLight: {
    color: colors.light.textSecondary,
  },
  labelDark: {
    color: colors.dark.textTertiary,
  },
  statusText: {
    fontSize: fontSize.base,
    fontWeight: fontWeight.medium,
    color: colors.error,
  },
  addressRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  addressText: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.medium,
    fontFamily: "monospace",
  },

  // Balance section
  balanceContent: {
    minHeight: 120,
  },
  balanceDisplay: {
    paddingVertical: spacing.lg,
  },
  assetCard: {
    padding: spacing.lg,
    borderRadius: 8,
    marginBottom: spacing.md,
  },
  assetCardLight: {
    backgroundColor: colors.light.cardSecondary,
  },
  assetCardDark: {
    backgroundColor: colors.dark.cardSecondary,
  },
  assetHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: spacing.sm,
  },
  assetInfo: {
    flexDirection: "row",
    alignItems: "center",
  },
  assetIcon: {
    fontSize: fontSize["2xl"],
    marginRight: spacing.md,
  },
  assetName: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
  },
  assetDescription: {
    fontSize: fontSize.sm,
  },
  assetBalance: {
    alignItems: "flex-end",
  },
  balanceAmount: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.bold,
  },
  balanceUsd: {
    fontSize: fontSize.sm,
  },

  // Empty state
  emptyState: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: spacing["3xl"],
  },
  emptyIcon: {
    fontSize: 48,
    marginBottom: spacing.md,
  },
  emptyTitle: {
    fontSize: fontSize.lg,
    fontWeight: fontWeight.semibold,
    marginBottom: spacing.sm,
  },
  emptyTitleLight: {
    color: colors.light.text,
  },
  emptyTitleDark: {
    color: colors.dark.textSecondary,
  },
  emptyDescription: {
    fontSize: fontSize.sm,
    textAlign: "center",
  },

  // Quick actions
  actionsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.md,
    marginTop: spacing.sm,
  },
  actionButton: {
    flex: 1,
    minWidth: "45%",
    padding: spacing.lg,
    borderRadius: 8,
    alignItems: "center",
    borderWidth: 1,
  },
  actionButtonLight: {
    backgroundColor: colors.light.cardSecondary,
    borderColor: colors.light.border,
  },
  actionButtonDark: {
    backgroundColor: colors.dark.cardSecondary,
    borderColor: colors.dark.border,
  },
  actionIcon: {
    fontSize: fontSize["2xl"],
    marginBottom: spacing.sm,
  },
  actionText: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  actionTextLight: {
    color: colors.light.text,
  },
  actionTextDark: {
    color: colors.dark.textSecondary,
  },
})
