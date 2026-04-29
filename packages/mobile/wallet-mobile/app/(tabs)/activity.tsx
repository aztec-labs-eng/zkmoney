import React, { useCallback, useEffect, useMemo, useState } from "react"
import { View, StyleSheet, Alert, Share, Linking } from "react-native"
import { useNavigation, useFocusEffect } from "expo-router"
import * as Clipboard from "expo-clipboard"
import type { Address } from "viem"
import {
  useAccountContext,
  useTransactions,
  Transaction,
  TokenTransaction,
  FaucetTransaction,
} from "@obsidion/front-core"
import {
  NativeActivityView,
  NativeWalletHistoryView,
  NativeManualTransferView,
  NativeTxDetailView,
  type ActivityFilter,
  type HomeTransactionKind,
  type NativeHomeTransactionDTO,
  type NativeTxDetailDTO,
} from "../../modules/native-ui"
import { truncateMiddle } from "@/utils/helpers"
import {
  asyncStorageAdapter,
  DepositStore,
  type DepositRecord,
  registerAwaitingFundsDeposit,
} from "../../src/backend"
import {
  BridgeActivityFeed,
  buildBridgeTxDetailDTO,
  type BridgeItem,
  WithdrawalStore,
  type WithdrawalRecord,
} from "../../src/backend/bridge"
import { buildWalletHistoryProps } from "../../src/backend/bridge/walletHistoryProps"
import { useWalletConnect } from "../../src/contexts/WalletConnectContext"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { WALLETS } from "../../src/wallet/wallets"
import { getL1TokenAddress, TARGET_CHAIN } from "../../src/wallet/config"
import { buildErc20TransferUriWithoutAmount } from "../../src/wallet/eip681"
import { ENS_GATEWAY_URL } from "../../src/config"

const ADDRESS_TO_NAME: Record<string, string> = {
  "0x15b7a9a3d3685e053bffec6bd35dfeb4beb2616831a8e93b65c0493bcb5b4138": "Maria Teixeira",
  "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12": "Theo",
  "0x0827e1c11d75d31bcc3bd290573a496516a527a1ca8313f05c32340f9a64d2ff": "Niall",
}

function resolveLabel(address: string | undefined, fallback: string): string {
  if (!address) return fallback
  return ADDRESS_TO_NAME[address] ?? truncateMiddle(address, 15)
}

function isTokenOrFaucetTx(tx: Transaction): tx is TokenTransaction | FaucetTransaction {
  return "token" in tx && tx.token != null
}

function formatFiat(amount: number, price: number, sign: "+" | "-"): string {
  const fiat = Math.abs(amount * price)
  return `${sign}$${fiat.toFixed(2)}`
}

export function transformTransactions(transactions: Transaction[]): NativeHomeTransactionDTO[] {
  return transactions.filter(isTokenOrFaucetTx).map((tx) => {
    const isSend = tx.action === "send"
    const isFaucet = tx.action === "faucet"
    const toAddress = isSend && "to" in tx && tx.to ? tx.to : undefined
    const fromAddress = !isSend && "from" in tx && tx.from ? tx.from : undefined

    const kind: HomeTransactionKind = isSend ? "sent" : "received"
    const counterparty = isFaucet
      ? "Faucet drip"
      : isSend
        ? resolveLabel(toAddress, "Unknown")
        : resolveLabel(fromAddress, "Unknown")

    return {
      id: tx.txHash || tx.queueId || String(tx.timestamp),
      counterparty,
      timestampMs: tx.timestamp,
      amountFormatted: formatFiat(tx.token.amount, tx.token.price, isSend ? "-" : "+"),
      kind,
      pending: tx.status === "pending",
    }
  })
}

export function transformDeposits(deposits: DepositRecord[]): NativeHomeTransactionDTO[] {
  return deposits.map((d) => {
    const isPending = d.phase !== "done" && d.phase !== "failed"
    const amountNumber = Number(d.amount)
    const amount = Number.isFinite(amountNumber) ? amountNumber : 0
    return {
      id: d.depositAddress,
      counterparty: "Stealth deposit",
      timestampMs: d.startTime,
      amountFormatted: formatFiat(amount, 1, "+"),
      kind: "deposit",
      pending: isPending,
    }
  })
}

export function transformWithdrawals(
  withdrawals: WithdrawalRecord[],
): NativeHomeTransactionDTO[] {
  return withdrawals.map((w) => {
    const isPending = w.phase !== "done" && w.phase !== "failed"
    const amountNumber = Number(w.amount)
    const amount = Number.isFinite(amountNumber) ? amountNumber : 0
    const recipientLabel = w.recipientAlias ?? truncateMiddle(w.recipient, 15)
    return {
      id: w.l2TxHash ?? w.localId,
      counterparty: recipientLabel,
      timestampMs: w.startTime,
      amountFormatted: formatFiat(amount, 1, "-"),
      kind: "withdraw",
      pending: isPending,
      avatar: { type: "brandGradientIcon", name: "arrow.up" },
    }
  })
}

function buildTxDetailDTO(tx: NativeHomeTransactionDTO): NativeTxDetailDTO {
  const kindMap: Record<HomeTransactionKind, NativeTxDetailDTO["kind"]> = {
    deposit: "deposit",
    withdraw: "withdrawal",
    sent: "transferSent",
    outgoingLink: "transferSent",
    received: "transferReceived",
    incomingRequest: "transferReceived",
  }
  return {
    id: tx.id,
    kind: kindMap[tx.kind],
    counterparty: tx.counterparty,
    amountFormatted: tx.amountFormatted,
    createdOn: new Date(tx.timestampMs).toLocaleString(),
    transactionId: tx.pending ? "Pending" : truncateMiddle(tx.id, 12),
    state: tx.pending
      ? { kind: "pending", progress: 0.3, timeRemaining: "3 minutes remaining..." }
      : { kind: "completed" },
    steps: [],
  }
}

const depositStore = DepositStore.get(asyncStorageAdapter)
const withdrawalStore = WithdrawalStore.get(asyncStorageAdapter)
const bridgeFeed = BridgeActivityFeed.get(depositStore, withdrawalStore)

export default function ActivityTab() {
  const { obsidionAccount } = useAccountContext()
  const { transactions } = useTransactions(obsidionAccount)
  const navigation = useNavigation()
  const walletConnect = useWalletConnect()
  const {
    setTabBarHidden,
    onDepositFlowStartWithWallet,
    onWithdrawFlowStartForLinkedWallet,
  } = useBottomSheet()

  const [deposits, setDeposits] = useState<DepositRecord[]>(() => depositStore.list())
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>(() =>
    withdrawalStore.list(),
  )
  const [feedItems, setFeedItems] = useState<BridgeItem[]>(() => bridgeFeed.list())
  const [activeFilter, setActiveFilter] = useState<ActivityFilter | null>(null)
  const [selectedTx, setSelectedTx] = useState<NativeTxDetailDTO | null>(null)

  useEffect(() => {
    let cancelled = false
    void depositStore.load().then(() => {
      if (!cancelled) setDeposits(depositStore.list())
    })
    const unsubscribe = depositStore.onListChanged((records) => {
      if (!cancelled) setDeposits(records)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void withdrawalStore.load().then(() => {
      if (!cancelled) setWithdrawals(withdrawalStore.list())
    })
    const unsubscribe = withdrawalStore.onListChanged((records) => {
      if (!cancelled) setWithdrawals(records)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    setFeedItems(bridgeFeed.list())
    const unsubscribe = bridgeFeed.onChanged((items) => setFeedItems(items))
    return () => {
      unsubscribe()
    }
  }, [])

  const [userTag, setUserTag] = useState("")
  useEffect(() => {
    if (!obsidionAccount) return
    const l2Address = obsidionAccount.getAddress().toString()
    fetch(`${ENS_GATEWAY_URL}/resolve-owner/${encodeURIComponent(l2Address)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.tag) setUserTag(data.tag)
      })
      .catch(() => {})
  }, [obsidionAccount])

  const visibleDeposits = useMemo(
    () => deposits.filter((d) => d.phase !== "awaiting_funds" && d.phase !== "expired"),
    [deposits],
  )

  const mergedTransactions = useMemo(
    () => [
      ...transformTransactions(transactions),
      ...transformDeposits(visibleDeposits),
      ...transformWithdrawals(withdrawals),
    ],
    [transactions, visibleDeposits, withdrawals],
  )

  const nativeTransactions = useMemo(
    () => JSON.stringify(mergedTransactions),
    [mergedTransactions],
  )

  const selectedTxJson = useMemo(
    () => (selectedTx ? JSON.stringify(selectedTx) : ""),
    [selectedTx],
  )

  // ── WalletHistory overlay (unchanged from pre-V2 routing) ─────────────

  // The thread the user tapped through to is keyed by `(provider, address)`
  // — same address linked from two providers produces two threads.
  const [viewingWalletAddress, setViewingWalletAddress] = useState<string | null>(null)
  const [viewingWalletProvider, setViewingWalletProvider] = useState<string | null>(null)

  const walletHistoryProps = useMemo(() => {
    if (!viewingWalletAddress) return null
    const props = buildWalletHistoryProps({
      targetAddressLower: viewingWalletAddress.toLowerCase(),
      targetProvider: viewingWalletProvider ?? "unknown",
      feedItems,
      walletContext: {
        walletAddress: walletConnect.connectedAddress ?? undefined,
        walletImageUrl:
          walletConnect.connectedWalletIcon ??
          WALLETS.find((w) => w.id === walletConnect.connectedWalletId)?.image_url,
      },
    })
    if (!props) return null
    return {
      walletName: props.walletName,
      walletAddress: props.walletAddressDisplay,
      walletAddressFull: props.walletAddressFull,
      walletImageUrl: props.walletImageUrl,
      transactions: props.transactions,
    }
  }, [
    viewingWalletAddress,
    viewingWalletProvider,
    feedItems,
    walletConnect.connectedAddress,
    walletConnect.connectedWalletIcon,
    walletConnect.connectedWalletId,
  ])

  const showWalletHistory = viewingWalletAddress !== null && walletHistoryProps !== null

  useEffect(() => {
    setTabBarHidden(showWalletHistory)
    return () => setTabBarHidden(false)
  }, [showWalletHistory, setTabBarHidden])

  // ── Manual transfer overlay ───────────────────────────────────────────

  const [showManualTransfer, setShowManualTransfer] = useState(false)
  const [manualIsGenerating, setManualIsGenerating] = useState(false)

  const manualTransferQrPayload = useMemo(() => {
    const address = walletConnect.depositAddress?.address
    if (!address) return ""
    return buildErc20TransferUriWithoutAmount({
      token: getL1TokenAddress(),
      chainId: TARGET_CHAIN.id,
      to: address as Address,
    })
  }, [walletConnect.depositAddress])

  // ── Callbacks ─────────────────────────────────────────────────────────

  const handleBack = useCallback(() => {
    navigation.navigate("index" as never)
  }, [navigation])

  const handleTransactionTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id

      const deposit = deposits.find(
        (d) => d.depositAddress.toLowerCase() === id.toLowerCase(),
      )
      if (deposit) {
        setSelectedTx(buildBridgeTxDetailDTO({ kind: "deposit", record: deposit }))
        return
      }
      const withdrawal = withdrawals.find((w) => (w.l2TxHash ?? w.localId) === id)
      if (withdrawal) {
        setSelectedTx(buildBridgeTxDetailDTO({ kind: "withdrawal", record: withdrawal }))
        return
      }

      // Token/faucet transfer rows open the new TxDetail overlay.
      const tx = mergedTransactions.find((t) => t.id === id)
      if (tx) {
        setSelectedTx(buildTxDetailDTO(tx))
      }
    },
    [deposits, withdrawals, mergedTransactions],
  )

  const handleWalletHistoryTransactionTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id
      const deposit = deposits.find(
        (d) => d.depositAddress.toLowerCase() === id.toLowerCase(),
      )
      if (deposit) {
        setSelectedTx(buildBridgeTxDetailDTO({ kind: "deposit", record: deposit }))
        return
      }
      const withdrawal = withdrawals.find((w) => (w.l2TxHash ?? w.localId) === id)
      if (withdrawal) {
        setSelectedTx(buildBridgeTxDetailDTO({ kind: "withdrawal", record: withdrawal }))
      }
    },
    [deposits, withdrawals],
  )

  const handleFilterChange = useCallback(
    (event: { nativeEvent: { filter: ActivityFilter | null } }) => {
      setActiveFilter(event.nativeEvent.filter)
    },
    [],
  )

  const handleTxDetailClose = useCallback(() => {
    setSelectedTx(null)
  }, [])

  const handleOpenExplorer = useCallback((event: { nativeEvent: { url: string } }) => {
    void Linking.openURL(event.nativeEvent.url).catch((err) => {
      console.warn("[Activity] open explorer failed:", err)
    })
  }, [])

  useFocusEffect(
    useCallback(() => {
      return () => {
        setSelectedTx(null)
      }
    }, []),
  )

  const handleWalletHistoryBack = useCallback(() => {
    setViewingWalletAddress(null)
    setViewingWalletProvider(null)
    setTabBarHidden(false)
  }, [setTabBarHidden])

  const handleWithdrawFromHistory = useCallback(() => {
    if (!walletHistoryProps?.walletAddressFull) return
    const address = walletHistoryProps.walletAddressFull
    const alias = walletHistoryProps.walletName
    setViewingWalletAddress(null)
    setViewingWalletProvider(null)
    setTabBarHidden(false)
    navigation.navigate("index" as never)
    requestAnimationFrame(() => onWithdrawFlowStartForLinkedWallet({ address, alias }))
  }, [
    walletHistoryProps,
    navigation,
    setTabBarHidden,
    onWithdrawFlowStartForLinkedWallet,
  ])

  const handleDepositFromHistory = useCallback(async () => {
    const walletName = walletHistoryProps?.walletName ?? ""
    const isCoinbase = walletName.toLowerCase().includes("coinbase")
    const isManual = walletName === "External Wallet"

    if (isCoinbase || isManual) {
      setManualIsGenerating(true)
      try {
        const deposit = await walletConnect.generateDepositAddress(userTag)
        try {
          await registerAwaitingFundsDeposit(deposit.address)
        } catch (err) {
          console.warn("[Activity] registerAwaitingFundsDeposit failed:", err)
        }
        setShowManualTransfer(true)
      } catch (err) {
        console.error("[Activity] Failed to generate deposit address:", err)
        Alert.alert("Error", "Failed to get deposit address.")
      } finally {
        setManualIsGenerating(false)
      }
      return
    }

    const walletNameLower = walletName.toLowerCase()
    const wallet = WALLETS.find(
      (w: any) =>
        walletNameLower.includes(w.name?.toLowerCase()) ||
        w.name?.toLowerCase().includes(walletNameLower),
    )
    setViewingWalletAddress(null)
    setViewingWalletProvider(null)
    setTabBarHidden(false)
    navigation.navigate("index" as never)
    if (wallet) {
      requestAnimationFrame(() => onDepositFlowStartWithWallet(wallet as any))
    }
  }, [
    walletHistoryProps,
    walletConnect,
    userTag,
    navigation,
    setTabBarHidden,
    onDepositFlowStartWithWallet,
  ])

  const handleManualBack = useCallback(() => {
    setShowManualTransfer(false)
  }, [])

  const handleCopyDepositAddress = useCallback(async () => {
    const address = walletConnect.depositAddress?.address
    if (!address) return
    try {
      await Clipboard.setStringAsync(address)
    } catch (err) {
      console.warn("[Activity] Clipboard copy failed:", err)
    }
  }, [walletConnect.depositAddress])

  const handleShareDepositAddress = useCallback(async () => {
    if (!manualTransferQrPayload) return
    try {
      await Share.share({ message: manualTransferQrPayload })
    } catch (err) {
      console.warn("[Activity] Share failed:", err)
    }
  }, [manualTransferQrPayload])

  const handleRefreshDepositAddress = useCallback(async () => {
    setManualIsGenerating(true)
    try {
      const deposit = await walletConnect.generateDepositAddress(userTag)
      try {
        await registerAwaitingFundsDeposit(deposit.address)
      } catch (err) {
        console.warn("[Activity] registerAwaitingFundsDeposit failed:", err)
      }
    } catch (err) {
      console.error("[Activity] Failed to refresh deposit address:", err)
      Alert.alert("Error", "Failed to refresh deposit address.")
    } finally {
      setManualIsGenerating(false)
    }
  }, [walletConnect, userTag])

  const showTxDetail = selectedTx !== null

  return (
    <View style={{ flex: 1 }}>
      <NativeActivityView
        style={StyleSheet.absoluteFill}
        transactions={nativeTransactions}
        activeFilter={activeFilter}
        onBack={handleBack}
        onFilterChange={handleFilterChange}
        onTransactionTap={handleTransactionTap}
      />

      <NativeWalletHistoryView
        style={StyleSheet.absoluteFill}
        pointerEvents={showWalletHistory ? "auto" : "none"}
        visible={showWalletHistory}
        walletName={walletHistoryProps?.walletName ?? ""}
        walletAddress={walletHistoryProps?.walletAddress ?? ""}
        walletImageUrl={walletHistoryProps?.walletImageUrl}
        transactions={walletHistoryProps?.transactions ?? []}
        onDepositAgainTap={handleDepositFromHistory}
        onWithdrawTap={handleWithdrawFromHistory}
        onTransactionTap={handleWalletHistoryTransactionTap}
        onBack={handleWalletHistoryBack}
      />

      <NativeManualTransferView
        style={StyleSheet.absoluteFill}
        pointerEvents={showManualTransfer ? "auto" : "none"}
        visible={showManualTransfer}
        depositAddress={walletConnect.depositAddress?.address ?? ""}
        tokenSymbol="USDC"
        networkName="Ethereum (ERC20)"
        qrPayload={manualTransferQrPayload}
        isGenerating={manualIsGenerating}
        onCopyTap={handleCopyDepositAddress}
        onShareTap={handleShareDepositAddress}
        onRefreshTap={handleRefreshDepositAddress}
        onBack={handleManualBack}
      />

      <NativeTxDetailView
        style={StyleSheet.absoluteFill}
        pointerEvents={showTxDetail ? "auto" : "none"}
        detail={selectedTxJson}
        onClose={handleTxDetailClose}
        onOpenExplorer={handleOpenExplorer}
      />
    </View>
  )
}
