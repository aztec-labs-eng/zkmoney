import React, { useCallback, useEffect, useMemo, useState } from "react"
import { View, StyleSheet, Alert, Share } from "react-native"
import { useNavigation } from "expo-router"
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
import { COINBASE_WALLET_ID } from "../../src/utils/deposit/depositFlowHelpers"

interface NativeTransaction {
  id: string
  type: string
  label: string
  amount: number
  symbol: string
  price: number
  timestamp: number
  status: string
}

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

function transformTransactions(transactions: Transaction[]): NativeTransaction[] {
  return transactions
    .filter(isTokenOrFaucetTx)
    .map((tx) => {
      const isSend = tx.action === "send"
      const isFaucet = tx.action === "faucet"
      const toAddress: string | undefined =
        isSend && "to" in tx && typeof tx.to === "string" ? tx.to : undefined
      const fromAddress: string | undefined =
        !isSend && "from" in tx && typeof tx.from === "string" ? tx.from : undefined

      return {
        id: tx.txHash || tx.queueId || String(tx.timestamp),
        type: isFaucet ? "faucet" : isSend ? "sent" : "received",
        label: isFaucet
          ? "Faucet drip"
          : isSend
            ? resolveLabel(toAddress, "Unknown")
            : resolveLabel(fromAddress, "Unknown"),
        amount: tx.token.amount,
        symbol: tx.token.symbol,
        price: tx.token.price,
        timestamp: tx.timestamp,
        status: tx.status,
      }
    })
}

/**
 * Map a DepositRecord onto the activity-tab transaction shape. Bridge phases
 * collapse to the three statuses the SwiftUI badge understands:
 *   - "pending": detecting | sweeping | claiming
 *   - "failed":  failed
 *   - (success): done
 *
 * The amount is parsed to a Number — DepositRecord stores it as a decimal
 * string ("12.5") so this is safe for display purposes.
 */
function transformDeposits(deposits: DepositRecord[]): NativeTransaction[] {
  return deposits.map((d) => {
    const status =
      d.phase === "failed" ? "failed" : d.phase === "done" ? "confirmed" : "pending"
    const amountNumber = Number(d.amount)
    return {
      id: d.depositAddress,
      type: "deposit",
      label: "Stealth deposit",
      amount: Number.isFinite(amountNumber) ? amountNumber : 0,
      symbol: d.tokenSymbol,
      price: 1, // No price feed for deposits — fiat row will read $X.XX of nominal
      timestamp: d.startTime,
      status,
    }
  })
}

/**
 * Map a WithdrawalRecord onto the activity-tab transaction shape. Same
 * status bucketing as deposits so the SwiftUI badge renders consistently.
 *
 * The row id is the withdrawal's stable key (`l2TxHash` once mined, else
 * `localId`) — matches what `WalletHistoryTransaction.id` carries in the
 * chat-thread view and what `onRetryFinalizationTap` passes back.
 */
function transformWithdrawals(withdrawals: WithdrawalRecord[]): NativeTransaction[] {
  return withdrawals.map((w) => {
    const status =
      w.phase === "failed" ? "failed" : w.phase === "done" ? "confirmed" : "pending"
    const amountNumber = Number(w.amount)
    const recipientLabel = w.recipientAlias ?? truncateMiddle(w.recipient, 15)
    return {
      id: w.l2TxHash ?? w.localId,
      type: "withdrawal",
      label: `Withdrawal to ${recipientLabel}`,
      amount: Number.isFinite(amountNumber) ? amountNumber : 0,
      symbol: w.tokenSymbol,
      price: 1,
      timestamp: w.startTime,
      status,
    }
  })
}

// DepositStore + WithdrawalStore singletons — same instances are used elsewhere.
// We instantiate them here too in case the user opens the activity tab before
// the deposit/withdraw flows have been entered this session.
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

  // Subscribe to deposit store changes so the list updates as the bridge
  // tracker advances each deposit through its phases.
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

  // Mirror for withdrawals. Await load() explicitly so a cold launch on the
  // activity tab (before any write this session) still sees persisted
  // records. RecordStore.load() emits listChanged once after parse, but the
  // initial render runs `list()` synchronously — the then-callback backfills
  // the real state.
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

  // Merged feed — drives WalletHistory grouping by L1 address so deposits and
  // withdrawals to the same wallet collapse into one chat thread.
  useEffect(() => {
    setFeedItems(bridgeFeed.list())
    const unsubscribe = bridgeFeed.onChanged((items) => setFeedItems(items))
    return () => {
      unsubscribe()
    }
  }, [])

  // Fetch user tag for stealth address generation (manual/Coinbase flows).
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

  // Hide `awaiting_funds` and `expired` records.
  const visibleDeposits = useMemo(
    () => deposits.filter((d) => d.phase !== "awaiting_funds" && d.phase !== "expired"),
    [deposits],
  )

  const nativeTransactions = useMemo(
    () =>
      JSON.stringify([
        ...transformTransactions(transactions),
        ...transformDeposits(visibleDeposits),
        ...transformWithdrawals(withdrawals),
      ]),
    [transactions, visibleDeposits, withdrawals],
  )

  // ── WalletHistory overlay ─────────────────────────────────────────────

  // The overlay is now keyed by L1 wallet address (lowercased). Tapping a
  // deposit row resolves its wallet; tapping a withdrawal row uses its
  // recipient directly. Either one opens the merged thread.
  const [viewingWalletAddress, setViewingWalletAddress] = useState<string | null>(null)

  const walletHistoryProps = useMemo(() => {
    if (!viewingWalletAddress) return null
    const props = buildWalletHistoryProps({
      targetAddressLower: viewingWalletAddress.toLowerCase(),
      feedItems,
      walletContext: {
        walletAddress: walletConnect.connectedAddress ?? undefined,
        walletImageUrl:
          walletConnect.connectedWalletIcon ??
          WALLETS.find((w) => w.id === walletConnect.connectedWalletId)?.image_url,
      },
    })
    if (!props) return null
    // Swift side still uses `walletAddress` for the truncated display value;
    // adapt here rather than rippling the rename through the native module.
    return {
      walletName: props.walletName,
      walletAddress: props.walletAddressDisplay,
      walletAddressFull: props.walletAddressFull,
      walletImageUrl: props.walletImageUrl,
      transactions: props.transactions,
    }
  }, [
    viewingWalletAddress,
    feedItems,
    walletConnect.connectedAddress,
    walletConnect.connectedWalletIcon,
    walletConnect.connectedWalletId,
  ])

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
      // Resolve the tapped row to an L1 wallet address:
      //   - deposit row id is the deposit address → look up walletAddress
      //   - withdrawal row id is l2TxHash || localId → look up recipient
      const deposit = deposits.find(
        (d) => d.depositAddress.toLowerCase() === id.toLowerCase(),
      )
      if (deposit?.walletAddress) {
        setViewingWalletAddress(deposit.walletAddress)
        setTabBarHidden(true)
        return
      }
      const withdrawal = withdrawals.find(
        (w) => (w.l2TxHash ?? w.localId) === id,
      )
      if (withdrawal?.recipient) {
        setViewingWalletAddress(withdrawal.recipient)
        setTabBarHidden(true)
      }
    },
    [deposits, withdrawals, setTabBarHidden],
  )

  const handleWalletHistoryBack = useCallback(() => {
    setViewingWalletAddress(null)
    setTabBarHidden(false)
  }, [setTabBarHidden])

  /**
   * Withdraw button handler for the WalletHistory overlay when it was opened
   * from the Activity tab. `WithdrawFlowNative` is hosted by the Home tab
   * (see app/(tabs)/index.tsx), so we navigate there first and then fire the
   * cross-tab handler from BottomSheetContext, mirroring the deposit-flow
   * handoff pattern below.
   */
  const handleWithdrawFromHistory = useCallback(() => {
    if (!walletHistoryProps?.walletAddressFull) return
    const address = walletHistoryProps.walletAddressFull
    const alias = walletHistoryProps.walletName
    setViewingWalletAddress(null)
    setTabBarHidden(false)
    navigation.navigate("index" as never)
    requestAnimationFrame(() => onWithdrawFlowStartForLinkedWallet({ address, alias }))
  }, [
    walletHistoryProps,
    navigation,
    setTabBarHidden,
    onWithdrawFlowStartForLinkedWallet,
  ])

  /**
   * Smart "Deposit" button routing from WalletHistory. Determines the
   * wallet type from the deposit group metadata and routes accordingly:
   *   - Coinbase → manual transfer page (QR + stealth address)
   *   - External/manual → manual transfer page
   *   - WC wallet → Home tab deposit flow, pre-connected to that wallet
   */
  const handleDepositFromHistory = useCallback(async () => {
    const walletName = walletHistoryProps?.walletName ?? ""
    const isCoinbase = walletName.toLowerCase().includes("coinbase")
    const isManual = walletName === "External Wallet"

    if (isCoinbase || isManual) {
      // Show manual transfer page with a fresh stealth address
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

    // WC wallet — look up by name and route to Home tab deposit flow.
    // Defer the handler call until after the tab switch animation so the
    // Home tab's useDepositFlow has re-rendered and the handler ref is live.
    const walletNameLower = walletName.toLowerCase()
    const wallet = WALLETS.find(
      (w: any) => walletNameLower.includes(w.name?.toLowerCase()) || w.name?.toLowerCase().includes(walletNameLower),
    )
    setViewingWalletAddress(null)
    setTabBarHidden(false)
    navigation.navigate("index" as never)
    if (wallet) {
      requestAnimationFrame(() => onDepositFlowStartWithWallet(wallet as any))
    }
  }, [walletHistoryProps, walletConnect, userTag, navigation, setTabBarHidden, onDepositFlowStartWithWallet])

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

  const showWalletHistory = viewingWalletAddress !== null && walletHistoryProps !== null

  return (
    <View style={{ flex: 1 }}>
      <NativeActivityView
        style={StyleSheet.absoluteFill}
        transactions={nativeTransactions}
        onBack={handleBack}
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
    </View>
  )
}
