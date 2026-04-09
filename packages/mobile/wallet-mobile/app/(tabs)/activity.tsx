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
  groupDeposits,
  findGroupForDeposit,
  registerAwaitingFundsDeposit,
} from "../../src/backend"
import { useWalletConnect } from "../../src/contexts/WalletConnectContext"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { WALLETS } from "../../src/wallet/wallets"
import { MOCK_ERC20_ADDRESS, TARGET_CHAIN } from "../../src/wallet/config"
import { buildErc20TransferUriWithoutAmount } from "../../src/wallet/eip681"
import { ENS_GATEWAY_URL } from "../../src/config"
import {
  COINBASE_WALLET_ID,
  depositRecordToTransaction,
  truncateAddress,
} from "../../src/utils/deposit/depositFlowHelpers"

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
      const toAddress = isSend && "to" in tx && tx.to ? tx.to : undefined
      const fromAddress = !isSend && "from" in tx && tx.from ? tx.from : undefined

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

// DepositStore singleton — same instance is used by WalletConnectContext.
// We instantiate it here too in case the user opens the activity tab before
// the deposit flow has been entered this session.
const depositStore = DepositStore.get(asyncStorageAdapter)

export default function ActivityTab() {
  const { obsidionAccount } = useAccountContext()
  const { transactions } = useTransactions(obsidionAccount)
  const navigation = useNavigation()
  const walletConnect = useWalletConnect()
  const { setTabBarHidden, onDepositFlowStartWithWallet } = useBottomSheet()

  const [deposits, setDeposits] = useState<DepositRecord[]>(() => depositStore.list())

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
      ]),
    [transactions, visibleDeposits],
  )

  // ── WalletHistory overlay ─────────────────────────────────────────────

  const [viewingDepositAddress, setViewingDepositAddress] = useState<string | null>(null)

  const walletHistoryProps = useMemo(() => {
    if (!viewingDepositAddress) return null

    const lookupKey = viewingDepositAddress.toLowerCase()
    const record = deposits.find(
      (r) =>
        r.depositAddress.toLowerCase() === lookupKey &&
        r.phase !== "awaiting_funds",
    )
    if (!record) return null

    const visibleRecords = deposits.filter((r) => r.phase !== "awaiting_funds")
    const groups = groupDeposits(visibleRecords)
    const group = findGroupForDeposit(groups, record.depositAddress)
    const members = group ? [...group.deposits].reverse() : [record]

    return {
      walletName:
        group?.walletName ?? record.walletName ?? walletConnect.connectedWalletName ?? "Wallet",
      walletAddress: group?.walletAddress
        ? truncateAddress(group.walletAddress)
        : record.walletAddress
          ? truncateAddress(record.walletAddress)
          : truncateAddress(walletConnect.connectedAddress ?? ""),
      walletImageUrl:
        group?.walletImageUrl ??
        record.walletImageUrl ??
        walletConnect.connectedWalletIcon ??
        WALLETS.find((w) => w.id === walletConnect.connectedWalletId)?.image_url,
      transactions: members.map(depositRecordToTransaction),
    }
  }, [viewingDepositAddress, deposits, walletConnect.connectedWalletName, walletConnect.connectedAddress, walletConnect.connectedWalletId, walletConnect.connectedWalletIcon])

  // ── Manual transfer overlay ───────────────────────────────────────────

  const [showManualTransfer, setShowManualTransfer] = useState(false)
  const [manualIsGenerating, setManualIsGenerating] = useState(false)

  const manualTransferQrPayload = useMemo(() => {
    const address = walletConnect.depositAddress?.address
    if (!address) return ""
    return buildErc20TransferUriWithoutAmount({
      token: MOCK_ERC20_ADDRESS,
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
      const isDeposit = deposits.some(
        (d) => d.depositAddress.toLowerCase() === id.toLowerCase(),
      )
      if (!isDeposit) return
      setViewingDepositAddress(id)
      setTabBarHidden(true)
    },
    [deposits, setTabBarHidden],
  )

  const handleWalletHistoryBack = useCallback(() => {
    setViewingDepositAddress(null)
    setTabBarHidden(false)
  }, [setTabBarHidden])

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
    setViewingDepositAddress(null)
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

  const showWalletHistory = viewingDepositAddress !== null && walletHistoryProps !== null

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
        onWithdrawTap={() => {}}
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
