import React, { useState } from "react"
import { View, Text, StyleSheet, TouchableOpacity } from "react-native"
import TransactionDetailsModal from "./TransactionDetailsModal"
import TransactionCard from "./TransactionCard"
import { Transaction } from "@obsidion/front-core"

interface TransactionsListProps {
  transactions: Transaction[]
  maxItems?: number
}

const TransactionsList = ({ transactions, maxItems }: TransactionsListProps) => {
  const [selectedTransaction, setSelectedTransaction] = useState<Transaction | null>(null)

  const sorted = [...transactions].sort((a, b) => b.timestamp - a.timestamp)
  const displayed = maxItems ? sorted.slice(0, maxItems) : sorted

  if (!sorted || sorted.length === 0) {
    return (
      <View style={styles.transactionsSection}>
        <Text style={styles.sectionTitle}>Transactions</Text>
        <Text style={styles.emptyText}>No transactions yet</Text>
      </View>
    )
  }

  return (
    <View style={styles.transactionsSection}>
      <Text style={styles.sectionTitle}>Transactions</Text>

      <View style={styles.transactionsList}>
        {displayed.map((transaction, index) => (
          <TouchableOpacity
            key={transaction.txHash || index}
            style={styles.transactionItem}
            onPress={() => setSelectedTransaction(transaction)}
            activeOpacity={0.7}
          >
            <TransactionCard transaction={transaction} />
          </TouchableOpacity>
        ))}
      </View>

      <TransactionDetailsModal
        transaction={selectedTransaction}
        visible={selectedTransaction !== null}
        onClose={() => setSelectedTransaction(null)}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  transactionsSection: {
    gap: 24,
    paddingHorizontal: 16,
    paddingBottom: 24,
  },
  sectionTitle: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 20,
    color: "#efefef",
    letterSpacing: 0.3,
    lineHeight: 27,
  },
  emptyText: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 14,
    color: "#9ca3af",
    textAlign: "center",
    paddingVertical: 20,
  },
  transactionsList: {
    gap: 12,
  },
  transactionItem: {
    backgroundColor: "#1c203d",
    borderRadius: 12,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
})

export default TransactionsList
