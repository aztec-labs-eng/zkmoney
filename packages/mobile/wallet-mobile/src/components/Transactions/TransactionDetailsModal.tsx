import React from "react"
import { View, Text, StyleSheet, Modal, ScrollView } from "react-native"
import { truncateMiddle, formatTimestamp, displaySymbol } from "@/utils/helpers"
import DetailsCard from "./DetailsCard"
import {
  Transaction,
  TokenTransaction,
  FaucetTransaction,
} from "@obsidion/front-core"
import { PrimaryButton } from "../ui/PrimaryButton"
import { BackButton } from "../ui/BackButton"
import { TRUNCATE_LENGTH } from "@/utils/constants"

interface TransactionDetailsModalProps {
  transaction: Transaction | null
  visible: boolean
  onClose: () => void
}

function isTokenOrFaucetTx(tx: Transaction): tx is TokenTransaction | FaucetTransaction {
  return "token" in tx && tx.token != null
}

const TransactionDetailsModal = ({
  transaction,
  visible,
  onClose,
}: TransactionDetailsModalProps) => {
  if (!transaction || !isTokenOrFaucetTx(transaction)) return null

  const { token, status, timestamp } = transaction
  const action = transaction.action
  const isSend = action === "send"
  const isFaucet = action === "faucet"
  const fiatAmount = token.amount * token.price
  const statusLabel = status.charAt(0).toUpperCase() + status.slice(1)

  return (
    <Modal
      visible={visible}
      transparent={true}
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <View style={styles.modalContainer}>
          {/* Header */}
          <View style={styles.header}>
            <View style={styles.emptySpace} />
            <Text style={styles.title}>Transaction Details</Text>
            <BackButton onPress={onClose} closeIcon={true} />
          </View>

          <ScrollView
            style={styles.content}
            showsVerticalScrollIndicator={false}
          >
            {/* Amount */}
            <View style={styles.amountSection}>
              <View style={styles.mainAmount}>
                <Text style={styles.dollarSign}>$</Text>
                <Text style={styles.amount}>
                  {fiatAmount.toLocaleString("en-US", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </Text>
                <Text style={styles.currency}>USD</Text>
              </View>
              <Text style={styles.tokenValue}>
                ~{token.amount.toPrecision(6)} {displaySymbol(token.symbol)}
              </Text>
            </View>

            <View style={styles.bottomPad} />

            {/* Details */}
            <DetailsCard
              items={[
                {
                  label: "Type",
                  value: isFaucet ? "Faucet" : isSend ? "Sent" : "Received",
                  valueStyle: styles.detailBold,
                },
                ...(isSend && "to" in transaction && transaction.to
                  ? [
                      {
                        label: "To",
                        value: (
                          <View style={styles.detailValue}>
                            <Text style={styles.detailNormal}>
                              {truncateMiddle(transaction.to, TRUNCATE_LENGTH)}
                            </Text>
                          </View>
                        ),
                      },
                    ]
                  : []),
                {
                  label: "Date",
                  value: formatTimestamp(timestamp),
                  valueStyle: styles.detailBold,
                },
                {
                  label: "Network",
                  value: "Aztec Testnet",
                },
                {
                  label: "Status",
                  value: statusLabel,
                  valueStyle: {
                    ...styles.detailBold,
                    ...(status === "success" && styles.statusCompleted),
                    ...(status === "failed" && styles.statusFailed),
                    ...(status === "pending" && styles.statusPending),
                  },
                },
              ]}
            />

            <PrimaryButton text="Close" onPress={onClose} primary={false} />
          </ScrollView>
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(3, 3, 3, 0.8)",
    justifyContent: "flex-end",
  },
  modalContainer: {
    backgroundColor: "#111534",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: "85%",
  },
  bottomPad: {
    height: 32,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 32,
  },
  emptySpace: {
    width: 32,
  },
  title: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 20,
    color: "#efefef",
    lineHeight: 20,
  },
  content: {
    paddingHorizontal: 16,
    paddingBottom: 24,
  },
  amountSection: {
    alignItems: "center",
    gap: 8,
    marginBottom: 16,
  },
  mainAmount: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "center",
    gap: 8,
  },
  dollarSign: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 32,
    color: "#efefef",
  },
  amount: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 32,
    color: "#efefef",
  },
  currency: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 14,
    color: "#efefef",
    letterSpacing: -0.154,
    lineHeight: 21,
    paddingBottom: 4,
  },
  tokenValue: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 14,
    color: "#9ca3af",
    letterSpacing: -0.154,
    lineHeight: 21,
  },
  detailValue: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
  },
  detailBold: {
    fontFamily: "Inter",
    fontSize: 16,
    color: "#efefef",
    fontWeight: "700",
    lineHeight: 24,
    letterSpacing: -0.176,
  },
  detailNormal: {
    fontFamily: "Inter",
    fontSize: 16,
    color: "#efefef",
    fontWeight: "400",
    lineHeight: 24,
    letterSpacing: -0.176,
  },
  statusCompleted: {
    color: "#33c677",
  },
  statusFailed: {
    color: "#ff4444",
  },
  statusPending: {
    color: "#f59e0b",
  },
})

export default TransactionDetailsModal
