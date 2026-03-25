import React from "react"
import { View, StyleSheet, ScrollView, Text } from "react-native"
import { useAccountContext, useTransactions } from "@obsidion/front-core"
import TransactionsList from "../../src/components/Transactions/TransactionsList"

export default function ActivityTab() {
  const { obsidionAccount } = useAccountContext()
  const { transactions } = useTransactions(obsidionAccount)

  if (!obsidionAccount) {
    return (
      <View style={styles.container}>
        <View style={styles.header}>
          <Text style={styles.title}>Activity</Text>
        </View>
        <Text style={styles.emptyText}>Create an account to see activity</Text>
      </View>
    )
  }

  return (
    <View style={styles.container}>
      <ScrollView style={styles.scrollView} contentContainerStyle={styles.scrollContent}>
        <View style={styles.header}>
          <Text style={styles.title}>Activity</Text>
        </View>
        <TransactionsList transactions={transactions} />
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#070908",
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: 24,
  },
  header: {
    paddingHorizontal: 16,
    paddingTop: 60,
    paddingBottom: 16,
  },
  title: {
    fontWeight: "600",
    fontSize: 24,
    color: "#efefef",
    lineHeight: 32,
  },
  emptyText: {
    color: "#9ca3af",
    fontSize: 16,
    textAlign: "center",
    marginTop: 100,
  },
})
