import React, { useEffect, useState, useCallback, useRef } from "react"
import { View, StyleSheet, ScrollView, Text } from "react-native"
import {
  useAccountContext,
  TransactionStore,
  TransactionQueueManager,
  globalEventEmitter,
  Transaction as FCTransaction,
} from "@obsidion/front-core"
import TransactionsList from "../components/Transactions/TransactionsList"

export function ActivityScreen() {
  const { obsidionAccount } = useAccountContext()
  const [transactions, setTransactions] = useState<FCTransaction[]>([])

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
    backgroundColor: "#111534",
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
    fontFamily: "Inter",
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
