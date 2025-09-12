import React, { useState } from "react"
import { View, Text, ScrollView, TouchableOpacity, Alert } from "react-native"
import { useAccountContext } from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import { CopyButton } from "./CopyButton"

interface HomeProps {
  isDarkMode: boolean
}

export const Home: React.FC<HomeProps> = ({ isDarkMode }) => {
  const { accountExists, setObsidionAccount, obsidionAccount, createAccount } = useAccountContext()
  const [isCreatingAccount, setIsCreatingAccount] = useState(false)
  const [accountStatus, setAccountStatus] = useState("")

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
          <View className="flex-row justify-between items-center">
            <Text
              className={`text-base font-medium ${isDarkMode ? "text-gray-400" : "text-gray-500"}`}
            >
              Network:
            </Text>
            <Text
              className={`text-base font-medium ${isDarkMode ? "text-gray-300" : "text-gray-800"}`}
            >
              Testnet
            </Text>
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
              isDarkMode ? "border-gray-600" : "border-gray-300"
            }`}
          >
            <Text className="text-gray-500 text-sm font-medium">+ Add Token</Text>
          </TouchableOpacity>
        </View>

        <View className="min-h-[120px]">
          <View className="items-center justify-center py-8">
            <Text className="text-5xl mb-3">💰</Text>
            <Text
              className={`text-lg font-semibold ${
                isDarkMode ? "text-gray-300" : "text-gray-700"
              } mb-2`}
            >
              No tokens yet
            </Text>
            <Text
              className={`text-sm ${isDarkMode ? "text-gray-400" : "text-gray-500"} text-center`}
            >
              Create an account to start managing your tokens
            </Text>
          </View>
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
