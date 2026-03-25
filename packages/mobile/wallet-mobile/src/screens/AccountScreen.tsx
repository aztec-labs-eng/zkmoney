import React, { useEffect, useState, useCallback, useRef } from "react"
import { View, StyleSheet, ScrollView, Text, TouchableOpacity, Alert } from "react-native"
import {
  useAccountContext,
  useAssetContext,
  ASSET_CONSTANTS,
  useFaucet,
  TransactionStore,
  TransactionQueueManager,
  globalEventEmitter,
  Transaction as FCTransaction,
} from "@obsidion/front-core"
import { ContractService, Visibility } from "@obsidion/sdk"
import Icon from "react-native-vector-icons/Feather"
import IonIcon from "react-native-vector-icons/Ionicons"
import { BalanceCard, HomeScreenHeader } from "../components/HomeScreen"
import { SendFlowModal } from "../components/Send"
import { ReceiveModal } from "../components/Receive"
import TransactionsList from "../components/Transactions/TransactionsList"

export function AccountScreen() {
  const { obsidionAccount } = useAccountContext()
  const { assets, loadAssets, bridgeService, assetsLoading } = useAssetContext()
  const { getFaucet } = useFaucet(bridgeService)
  const [sendModalVisible, setSendModalVisible] = useState(false)
  const [receiveModalVisible, setReceiveModalVisible] = useState(false)
  const [isFauceting, setIsFauceting] = useState(false)
  const [transactions, setTransactions] = useState<FCTransaction[]>([])

  const usdcAsset = assets?.find((a) => a.symbol === "USDC") ?? null
  const balanceUsd = usdcAsset ? usdcAsset.balance * usdcAsset.price : 0

  const loadTransactions = useCallback(async () => {
    try {
      const txs = await TransactionStore.getTransactions()
      setTransactions(txs)
    } catch {
      setTransactions([])
    }
  }, [])

  const isActive = useRef(true)

  useEffect(() => {
    if (!obsidionAccount) return

    isActive.current = true
    loadTransactions()

    const refreshInterval = setInterval(() => {
      if (isActive.current) {
        loadTransactions()
      }
    }, 3000)

    const handleQueueUpdate = () => {
      if (isActive.current) loadTransactions()
    }
    const handleAccountUpdate = () => {
      if (isActive.current) loadTransactions()
    }

    const queueManager = TransactionQueueManager.getInstance()
    queueManager.on("queueUpdated", handleQueueUpdate)
    globalEventEmitter.onAccountUpdated(handleAccountUpdate)

    return () => {
      isActive.current = false
      clearInterval(refreshInterval)
      queueManager.off("queueUpdated", handleQueueUpdate)
      globalEventEmitter.offAccountUpdated(handleAccountUpdate)
    }
  }, [obsidionAccount, loadTransactions])

  // Initial asset loading is handled by useAsset hook's init in the provider.
  // No need for a second loadAssets call here — it was causing redundant
  // concurrent RPC calls (duplicate fetchTokenInformation, getBalances, etc.).

  const handleFaucet = async () => {
    if (isFauceting) return

    setIsFauceting(true)
    try {
      const result = await getFaucet("USDC")

      if (result) {
        Alert.alert("Success", "USDC faucet tokens added")

        const usdc = ASSET_CONSTANTS.USDC
        const usdcAddr = await ContractService.getInstance().getContractAddress("USDC")

        if (usdcAddr) {
          await loadAssets({
            bypassLoadingCheck: true,
            onlyPrivateOrPublic: Visibility.PRIVATE,
            tokensToUpdateBalance: [
              {
                address: usdcAddr.toString(),
                symbol: usdc.symbol,
                decimals: usdc.decimals,
                name: usdc.name,
              },
            ],
          })
        }

        await loadTransactions()
      } else {
        Alert.alert("Failed", "Faucet request failed")
      }
    } catch (error) {
      console.error("Faucet error:", error)
      Alert.alert(
        "Error",
        `Faucet failed: ${error instanceof Error ? error.message : "Unknown error"}`,
      )
    } finally {
      setIsFauceting(false)
    }
  }

  if (!obsidionAccount) {
    return (
      <View style={styles.container}>
        <Text style={styles.emptyText}>No account found</Text>
      </View>
    )
  }

  const accountAddress = obsidionAccount.getAddress().toString()

  return (
    <View style={styles.container}>
      <ScrollView style={styles.scrollView} contentContainerStyle={styles.scrollContent}>
        <HomeScreenHeader name="Mobile Account" />
        <BalanceCard balanceUsd={balanceUsd} address={accountAddress} loading={assetsLoading} />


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

          <TouchableOpacity
            style={styles.actionButton}
            onPress={handleFaucet}
            activeOpacity={0.7}
            disabled={isFauceting}
          >
            <View style={[styles.iconCircle, isFauceting && styles.iconCircleDisabled]}>
              <IonIcon name="water" size={24} color="#ffffff" />
            </View>
            <Text style={styles.actionButtonText}>{isFauceting ? "Sending..." : "Faucet"}</Text>
          </TouchableOpacity>
        </View>

        {/* Transactions List */}
        <TransactionsList transactions={transactions} />
      </ScrollView>

      {/* Modals */}
      <SendFlowModal
        visible={sendModalVisible}
        ethAsset={usdcAsset}
        onClose={() => {
          setSendModalVisible(false)
        }}
        onSendComplete={async () => {
          loadTransactions()
          const usdc = ASSET_CONSTANTS.USDC
          const usdcAddr = await ContractService.getInstance().getContractAddress("USDC")
          if (usdcAddr) {
            loadAssets({
              bypassLoadingCheck: true,
              onlyPrivateOrPublic: Visibility.PRIVATE,
              tokensToUpdateBalance: [
                {
                  address: usdcAddr.toString(),
                  symbol: usdc.symbol,
                  decimals: usdc.decimals,
                  name: usdc.name,
                },
              ],
            })
          }
        }}
      />
      <ReceiveModal
        visible={receiveModalVisible}
        address={accountAddress}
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
