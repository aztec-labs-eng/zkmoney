import React, { useState } from "react"
import { View, Text, StyleSheet, TouchableOpacity } from "react-native"
import TransactionDetailsModal from "./TransactionDetailsModal"
import TransactionCard from "./TransactionCard"
import { Transaction } from "@/utils/types"

interface TransactionsListProps {
  transactions: Transaction[]
}

const TransactionsList = ({ transactions }: TransactionsListProps) => {
  const [selectedTransaction, setSelectedTransaction] = useState<Transaction | null>(null)

  if (!transactions || transactions.length === 0) {
    return null
  }

  return (
    <View style={styles.transactionsSection}>
      <Text style={styles.sectionTitle}>Transactions</Text>

      <View style={styles.transactionsList}>
        {transactions.map((transaction, index) => (
          <TouchableOpacity
            key={index}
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
