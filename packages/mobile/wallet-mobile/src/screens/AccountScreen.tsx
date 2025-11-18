import React, { useEffect, useState } from "react"
import { View, StyleSheet, ScrollView, Text, TouchableOpacity } from "react-native"
import { useAccountContext, useAssetContext, Asset, ASSET_CONSTANTS } from "@obsidion/front-core"
import { ContractService, Visibility } from "@obsidion/sdk"
import { BalanceCard, HomeScreenHeader } from "../components/HomeScreen"
import { FaucetFlowModal } from "../components/Faucet"
import { SendFlowModal } from "../components/Send"
import { ReceiveModal } from "../components/Receive"
import TransactionsList from "../components/Transactions/TransactionsList"
import { Account, Token } from "../utils/types"

export function AccountScreen() {
  const { obsidionAccount } = useAccountContext()
  const { assets, loadAssets } = useAssetContext()
  const [faucetModalVisible, setFaucetModalVisible] = useState(false)
  const [sendModalVisible, setSendModalVisible] = useState(false)
  const [receiveModalVisible, setReceiveModalVisible] = useState(false)

  // Load assets on mount
  useEffect(() => {
    const loadInitialAssets = async () => {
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
    }

    if (obsidionAccount) {
      loadInitialAssets()
    }
  }, [obsidionAccount])

  if (!obsidionAccount) {
    return (
      <View style={styles.container}>
        <Text style={styles.emptyText}>No account found</Text>
      </View>
    )
  }

  // Convert front-core Account to UI Account type
  const account: Account = {
    name: "Mobile Account",
    address: obsidionAccount.getAddress().toString(),
    icon: require("@/assets/images/me/obsidion-logo.png"),
    totalBalance: {
      total: 0, // TODO: Calculate from assets
      private: 0,
      public: 0,
    },
    transactions: [],
  }

  // Convert front-core Assets to UI Token type
  const tokens: Token[] = (assets || []).map((asset: Asset) => ({
    address: asset.address,
    symbol: asset.symbol,
    name: asset.name || asset.symbol,
    logo: asset.logo,
    balances: {
      total: asset.balance,
      private: asset.balance,
      public: 0,
    },
    fiatValue: 0,
  }))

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
          >
            <Text style={styles.actionButtonText}>Receive</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.actionButton} onPress={() => setSendModalVisible(true)}>
            <Text style={styles.actionButtonText}>Send</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.actionButton} onPress={() => setFaucetModalVisible(true)}>
            <Text style={styles.actionButtonText}>Faucet</Text>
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
    paddingHorizontal: 16,
    gap: 12,
    marginTop: 24,
  },
  actionButton: {
    flex: 1,
    backgroundColor: "#1e2348",
    paddingVertical: 16,
    borderRadius: 12,
    alignItems: "center",
  },
  actionButtonText: {
    color: "#ffffff",
    fontSize: 16,
    fontWeight: "600",
  },
})
