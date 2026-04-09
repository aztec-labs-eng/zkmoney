import React, { useCallback, useEffect, useMemo, useState } from "react"
import { StyleSheet } from "react-native"
import { useNavigation } from "expo-router"
import {
  useAccountContext,
  useTransactions,
  Transaction,
  TokenTransaction,
  FaucetTransaction,
} from "@obsidion/front-core"
import { NativeActivityView } from "../../modules/native-ui"
import { truncateMiddle } from "@/utils/helpers"
import {
  asyncStorageAdapter,
  DepositStore,
  type DepositRecord,
} from "../../src/backend"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"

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
  const { onWalletHistoryOpen } = useBottomSheet()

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

  // Hide `awaiting_funds` and `expired` records. `awaiting_funds` is for
  // EIP-681 deposits whose funds have not been observed on-chain yet (user
  // is still in Coinbase, or rejected). `expired` is for intents the user
  // abandoned past the DepositTrackingService TTL — they stay in the store
  // for revival on next app start but must not clutter the activity feed.
  // Both become visible once the gateway confirms via fundingTxHash.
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

  const handleBack = useCallback(() => {
    navigation.navigate("index" as never)
  }, [navigation])

  const handleTransactionTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id
      // Only deposit rows have an address-shaped id matching a DepositRecord;
      // L2 transactions are tx hashes / queue ids and are not tappable yet.
      const isDeposit = deposits.some(
        (d) => d.depositAddress.toLowerCase() === id.toLowerCase(),
      )
      if (!isDeposit) return
      navigation.navigate("index" as never)
      // Defer the modal open until after the tab-switch animation so the
      // WalletHistory overlay appears on top of the home tab content.
      requestAnimationFrame(() => onWalletHistoryOpen(id))
    },
    [deposits, navigation, onWalletHistoryOpen],
  )

  return (
    <NativeActivityView
      style={StyleSheet.absoluteFill}
      transactions={nativeTransactions}
      onBack={handleBack}
      onTransactionTap={handleTransactionTap}
    />
  )
}
