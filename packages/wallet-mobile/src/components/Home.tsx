import React, { useEffect, useState } from "react"
import { View, Text, ScrollView, TouchableOpacity, Alert } from "react-native"
import * as Updates from "expo-updates"
import {
  ASSET_CONSTANTS,
  useAccountContext,
  useAssetContext,
  useFaucet,
} from "@obsidion/front-core"
import { AUTH_TYPE, ContractService, Visibility } from "@obsidion/sdk"
import { CopyButton } from "./CopyButton"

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

  return (
    <ScrollView
      className={`flex-1 ${isDarkMode ? "bg-gray-900" : "bg-gray-50"}`}
      showsVerticalScrollIndicator={false}
    >
      {/* Account Display Section */}
      <View className={`${isDarkMode ? "bg-gray-800" : "bg-white"} m-4 p-5 rounded-xl shadow-lg`}>
        <View className="flex-row justify-between items-center mb-4">
          <Text
            className={`text-xl font-bold ${isDarkMode ? "text-gray-50" : "text-gray-800"} mb-4`}
          >
            Account
          </Text>
          <View className="flex-row gap-2">
            <TouchableOpacity
              className={`px-3 py-2 rounded-lg ${isDarkMode ? "bg-gray-600" : "bg-gray-400"} ${
                isReloading ? "opacity-60" : ""
              }`}
              onPress={handleReload}
              disabled={isReloading}
            >
              <Text className="text-white text-sm font-semibold">
                {isReloading ? "🔄" : "🔄 Reload"}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              className={`px-4 py-2 rounded-lg ${isDarkMode ? "bg-purple-700" : "bg-purple-500"} ${
                isCreatingAccount || accountExists ? "bg-gray-400 opacity-60" : ""
              }`}
              onPress={handleCreateAccount}
              disabled={isCreatingAccount || accountExists}
            >
              <Text className="text-white text-sm font-semibold">
                {isCreatingAccount
                  ? "Creating..."
                  : accountExists
                  ? "Account Created"
                  : "+ Create Account"}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        <View className="gap-3">
          <View className="flex-row justify-between items-center">
            <Text
              className={`text-base font-medium ${isDarkMode ? "text-gray-400" : "text-gray-500"}`}
            >
              Status:
            </Text>
            <Text className="text-base font-medium text-red-500">
              {accountStatus || (accountExists ? "Account Ready" : "No Account")}
            </Text>
          </View>
          <View className="flex-row justify-between items-center">
            <Text
              className={`text-base font-medium ${isDarkMode ? "text-gray-400" : "text-gray-500"}`}
            >
              Address:
            </Text>

            <View className="flex-row items-center">
              <Text
                className={`text-base font-medium ${
                  isDarkMode ? "text-gray-300" : "text-gray-800"
                } font-mono text-xs`}
              >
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
      </View>

      {/* Balance Section */}
      <View className={`${isDarkMode ? "bg-gray-800" : "bg-white"} m-4 p-5 rounded-xl shadow-lg`}>
        <View className="flex-row justify-between items-center mb-4">
          <Text
            className={`text-xl font-bold ${isDarkMode ? "text-gray-50" : "text-gray-800"} mb-4`}
          >
            Balances
          </Text>
          <TouchableOpacity
            className={`border px-3 py-1.5 rounded-lg ${
              isDarkMode ? "border-gray-600 bg-blue-600" : "border-gray-300 bg-blue-500"
            } ${!accountExists || isFaucetLoading ? "opacity-50" : ""}`}
            onPress={handleFaucet}
            disabled={!accountExists || isFaucetLoading}
          >
            <Text className="text-white text-sm font-medium">
              {isFaucetLoading ? "Getting..." : "🚰 Get WETH"}
            </Text>
          </TouchableOpacity>
        </View>

        <View className="min-h-[120px]">
          {hasWethBalance ? (
            <View className="py-4">
              {/* WETH Balance Display */}
              <View className={`p-4 rounded-lg ${isDarkMode ? "bg-gray-700" : "bg-gray-50"} mb-3`}>
                <View className="flex-row justify-between items-center mb-2">
                  <View className="flex-row items-center">
                    <Text className="text-2xl mr-3">Ξ</Text>
                    <View>
                      <Text
                        className={`text-lg font-semibold ${
                          isDarkMode ? "text-white" : "text-gray-800"
                        }`}
                      >
                        WETH
                      </Text>
                      <Text className={`text-sm ${isDarkMode ? "text-gray-400" : "text-gray-500"}`}>
                        Wrapped Ethereum
                      </Text>
                    </View>
                  </View>
                  <View className="items-end">
                    <Text
                      className={`text-lg font-bold ${isDarkMode ? "text-white" : "text-gray-800"}`}
                    >
                      {wethAsset?.balance.toFixed(4)} WETH
                    </Text>
                    <Text className={`text-sm ${isDarkMode ? "text-gray-400" : "text-gray-500"}`}>
                      ${((wethAsset?.balance || 0) * (wethAsset?.price || 0)).toFixed(2)}
                    </Text>
                  </View>
                </View>
              </View>
            </View>
          ) : (
            <View className="items-center justify-center py-8">
              <Text className="text-5xl mb-3">💰</Text>
              <Text
                className={`text-lg font-semibold ${
                  isDarkMode ? "text-gray-300" : "text-gray-700"
                } mb-2`}
              >
                No WETH yet
              </Text>
              <Text
                className={`text-sm ${isDarkMode ? "text-gray-400" : "text-gray-500"} text-center`}
              >
                {accountExists
                  ? "Tap 'Get WETH' to receive tokens from faucet"
                  : "Create an account to start managing your tokens"}
              </Text>
            </View>
          )}
        </View>
      </View>

      {/* Quick Actions */}
      <View className={`${isDarkMode ? "bg-gray-800" : "bg-white"} m-4 p-5 rounded-xl shadow-lg`}>
        <Text className={`text-xl font-bold ${isDarkMode ? "text-gray-50" : "text-gray-800"}`}>
          Quick Actions
        </Text>

        <View className="flex-row flex-wrap gap-3 mt-2">
          <TouchableOpacity
            className={`flex-1 min-w-[45%] ${
              isDarkMode ? "bg-gray-700 border-gray-600" : "bg-gray-50 border-gray-200"
            } p-4 rounded-lg items-center border`}
          >
            <Text className="text-2xl mb-2">📤</Text>
            <Text
              className={`text-sm font-medium ${isDarkMode ? "text-gray-300" : "text-gray-700"}`}
            >
              Send
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            className={`flex-1 min-w-[45%] ${
              isDarkMode ? "bg-gray-700 border-gray-600" : "bg-gray-50 border-gray-200"
            } p-4 rounded-lg items-center border`}
          >
            <Text className="text-2xl mb-2">📥</Text>
            <Text
              className={`text-sm font-medium ${isDarkMode ? "text-gray-300" : "text-gray-700"}`}
            >
              Receive
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            className={`flex-1 min-w-[45%] ${
              isDarkMode ? "bg-gray-700 border-gray-600" : "bg-gray-50 border-gray-200"
            } p-4 rounded-lg items-center border`}
          >
            <Text className="text-2xl mb-2">📧</Text>
            <Text
              className={`text-sm font-medium ${isDarkMode ? "text-gray-300" : "text-gray-700"}`}
            >
              Email Pay
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            className={`flex-1 min-w-[45%] ${
              isDarkMode ? "bg-gray-700 border-gray-600" : "bg-gray-50 border-gray-200"
            } p-4 rounded-lg items-center border`}
          >
            <Text className="text-2xl mb-2">🔄</Text>
            <Text
              className={`text-sm font-medium ${isDarkMode ? "text-gray-300" : "text-gray-700"}`}
            >
              Bridge
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Recent Activity */}
      <View className={`${isDarkMode ? "bg-gray-800" : "bg-white"} m-4 p-5 rounded-xl shadow-lg`}>
        <Text className={`text-xl font-bold ${isDarkMode ? "text-gray-50" : "text-gray-800"}`}>
          Recent Activity
        </Text>

        <View className="items-center justify-center py-8">
          <Text className="text-5xl mb-3">📝</Text>
          <Text
            className={`text-lg font-semibold ${
              isDarkMode ? "text-gray-300" : "text-gray-700"
            } mb-2`}
          >
            No transactions yet
          </Text>
          <Text className={`text-sm ${isDarkMode ? "text-gray-400" : "text-gray-500"} text-center`}>
            Your transaction history will appear here
          </Text>
        </View>
      </View>
    </ScrollView>
  )
}
