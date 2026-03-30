import React, { useCallback, useMemo } from "react"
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

export default function ActivityTab() {
  const { obsidionAccount } = useAccountContext()
  const { transactions } = useTransactions(obsidionAccount)
  const navigation = useNavigation()

  const nativeTransactions = useMemo(
    () => JSON.stringify(transformTransactions(transactions)),
    [transactions],
  )

  const handleBack = useCallback(() => {
    navigation.navigate("index" as never)
  }, [navigation])

  return (
    <NativeActivityView
      style={StyleSheet.absoluteFill}
      transactions={nativeTransactions}
      onBack={handleBack}
      onTransactionTap={() => {}}
    />
  )
}
