import React, { useEffect, useState } from "react"
import { View, StyleSheet, ScrollView, Text, TouchableOpacity, Alert } from "react-native"
import {
  useAccountContext,
  useAssetContext,
  Asset,
  ASSET_CONSTANTS,
  useFaucet,
} from "@obsidion/front-core"
import { ContractService, Visibility } from "@obsidion/sdk"
import Icon from "react-native-vector-icons/Feather"
import IonIcon from "react-native-vector-icons/Ionicons"
import { BalanceCard, HomeScreenHeader } from "../components/HomeScreen"
import { FaucetFlowModal } from "../components/Faucet"
import { SendFlowModal } from "../components/Send"
import { ReceiveModal } from "../components/Receive"
import TransactionsList from "../components/Transactions/TransactionsList"
import { Account, Token } from "../utils/types"
import {
  transactions as mockTransactions,
  tokens as mockTokens,
  account as mockAccount,
} from "../utils/MockData"

export function AccountScreen() {
  const { obsidionAccount } = useAccountContext()
  const { assets, loadAssets, tokenService } = useAssetContext()
  const { getFaucet } = useFaucet(tokenService)
  const [faucetModalVisible, setFaucetModalVisible] = useState(false)
  const [sendModalVisible, setSendModalVisible] = useState(false)
  const [receiveModalVisible, setReceiveModalVisible] = useState(false)
  const [isSending, setIsSending] = useState(false)

  // TEMPORARY: Test faucet function
  const handleTestFaucet = async () => {
    if (isSending) return

    setIsSending(true)
    Alert.alert("Testing Faucet", "Requesting WETH tokens...")

    try {
      const result = await getFaucet("WETH")

      if (result) {
        Alert.alert("Success!", "Faucet tokens added successfully")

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
        Alert.alert("Failed", "Faucet request failed")
      }
    } catch (error) {
      console.error("Faucet test error:", error)
      Alert.alert(
        "Error",
        `Faucet failed: ${error instanceof Error ? error.message : "Unknown error"}`,
      )
    } finally {
      setIsSending(false)
    }
  }

  // // Load assets on mount
  // useEffect(() => {
  //   const loadInitialAssets = async () => {
  //     const weth = ASSET_CONSTANTS.WETH
  //     const wethAddr = await ContractService.getInstance().getContractAddress("WETH")

  //     if (wethAddr) {
  //       await loadAssets({
  //         bypassLoadingCheck: true,
  //         onlyPrivateOrPublic: Visibility.PRIVATE,
  //         tokensToUpdateBalance: [
  //           {
  //             address: wethAddr.toString(),
  //             symbol: weth.symbol,
  //             decimals: weth.decimals,
  //             name: weth.name,
  //           },
  //         ],
  //       })
  //     }
  //   }

  //   if (obsidionAccount) {
  //     loadInitialAssets()
  //   }
  // }, [obsidionAccount])

  if (!obsidionAccount) {
    return (
      <View style={styles.container}>
        <Text style={styles.emptyText}>No account found</Text>
      </View>
    )
  }

  // Convert front-core Account to UI Account type
  // Using mock data for now - TODO: Replace with real data when available
  const account: Account = {
    name: mockAccount.name,
    address: obsidionAccount.getAddress().toString(),
    icon: mockAccount.icon,
    totalBalance: mockAccount.totalBalance,
    transactions: mockTransactions,
  }

  // Convert front-core Assets to UI Token type
  // For now, use mock tokens - TODO: Replace with real assets when available
  const tokens: Token[] = mockTokens

  return (
    <View style={styles.container}>
      <ScrollView style={styles.scrollView} contentContainerStyle={styles.scrollContent}>
        <HomeScreenHeader account={account} />
        <BalanceCard account={account} />

        {/* Action Buttons */}
        <View style={styles.actionsContainer}>
          <TouchableOpacity
            style={styles.actionButton}
            onPress={() => setReceiveModalVisible(true)}
            activeOpacity={0.7}
          >
            <View style={styles.iconCircle}>
              <Icon name="arrow-down" size={28} color="#ffffff" />
            </View>
            <Text style={styles.actionButtonText}>Receive</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.actionButton}
            onPress={() => setSendModalVisible(true)}
            activeOpacity={0.7}
          >
            <View style={styles.iconCircle}>
              <Icon name="send" size={24} color="#ffffff" />
            </View>
            <Text style={styles.actionButtonText}>Send</Text>
          </TouchableOpacity>

          {/* <TouchableOpacity style={styles.actionButton} onPress={() => {}} activeOpacity={0.7}>
            <View style={styles.iconCircle}>
              <Icon name="users" size={26} color="#ffffff" />
            </View>
            <Text style={styles.actionButtonText}>Contacts</Text>
          </TouchableOpacity> */}

          <TouchableOpacity
            style={styles.actionButton}
            onPress={handleTestFaucet}
            activeOpacity={0.7}
            disabled={isSending}
          >
            <View style={[styles.iconCircle, isSending && styles.iconCircleDisabled]}>
              <IonIcon name="water" size={24} color="#ffffff" />
            </View>
            <Text style={styles.actionButtonText}>{isSending ? "Sending..." : "Faucet"}</Text>
          </TouchableOpacity>
        </View>

        {/* Transactions List */}
        <TransactionsList transactions={account.transactions} />
      </ScrollView>

      {/* Modals */}
      <FaucetFlowModal
        visible={faucetModalVisible}
        tokens={tokens}
        onClose={() => setFaucetModalVisible(false)}
      />
      <SendFlowModal
        visible={sendModalVisible}
        tokens={tokens}
        onClose={() => setSendModalVisible(false)}
      />
      <ReceiveModal
        visible={receiveModalVisible}
        address={account.address}
        onClose={() => setReceiveModalVisible(false)}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#111534",
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: 24,
  },
  emptyText: {
    color: "#ffffff",
    fontSize: 16,
    textAlign: "center",
    marginTop: 100,
  },
  actionsContainer: {
    flexDirection: "row",
    paddingHorizontal: 24,
    justifyContent: "space-around",
    alignItems: "center",
    marginTop: 32,
    marginBottom: 40,
  },
  actionButton: {
    alignItems: "center",
    gap: 8,
  },
  iconCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: "#5b5fc7",
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#5b5fc7",
    shadowOffset: {
      width: 0,
      height: 4,
    },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
  },
  iconCircleDisabled: {
    backgroundColor: "#3a3d7a",
    opacity: 0.6,
  },
  actionButtonText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "500",
    marginTop: 4,
  },
})
