import React from "react"
import {
  View,
  Text,
  StyleSheet,
  Modal,
  ScrollView,
} from "react-native"
import { formatDate, getAccountAlias, getAlias, truncateMiddle } from "@/utils/helpers"
import DetailsCard from "./DetailsCard"
import { Transaction } from "@/utils/types"
import { PrimaryButton } from "../ui/PrimaryButton"
import { BackButton } from "../ui/BackButton"
import { TRUNCATE_LENGTH } from "@/utils/constants"
import { SummaryHeader } from "../ui/SummaryHeader"

interface TransactionDetailsModalProps {
  transaction: Transaction | null
  visible: boolean
  onClose: () => void
}



const TransactionDetailsModal = ({
  transaction,
  visible,
  onClose,
}: TransactionDetailsModalProps) => {
  // const { preferences } = useObsidionWallet()
  if (!transaction) return null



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

            <SummaryHeader
              selectedToken={transaction.token}
              usdAmount={transaction.fiatAmount}
              tokenAmount={transaction.amount}
            />

            <View style={styles.bottomPad}/>


            {/* Details */}
            <DetailsCard
              items={[
                {
                  label: "From",
                  value: (
                    <View style={styles.detailValue}>
                      <Text style={styles.detailBold}>
                        {getAccountAlias(transaction.sender ?? "")}{" "}
                      </Text>
                      <Text style={styles.detailNormal}>
                        ({truncateMiddle(transaction.token.address, TRUNCATE_LENGTH)})
                      </Text>
                    </View>
                  ),
                },
                {
                  label: "To",
                  value: (
                    <View style={styles.detailValue}>
                      <Text style={styles.detailBold}>
                        {getAlias(transaction.recipient ?? "", "recipient")}{" "}
                      </Text>
                      <Text style={styles.detailNormal}>
                        ({truncateMiddle(transaction.token.address, TRUNCATE_LENGTH)})
                      </Text>
                    </View>
                  ),
                },
                {
                  label: "Date",
                  value: formatDate(transaction.timestamp),
                  valueStyle: styles.detailBold,
                },
                {
                  label: "Network",
                  value: transaction.network,
                },
                {
                  label: "Network Fee",
                  value: "$0.15",
                  valueStyle: styles.detailBold,
                },
                {
                  label: "Status",
                  value:
                    transaction.status.charAt(0).toUpperCase() +
                    transaction.status.slice(1),
                  valueStyle: {
                    ...styles.detailBold,
                    ...(transaction.status === "completed" && styles.statusCompleted),
                    ...(transaction.status === "failed" && styles.statusFailed),
                    ...(transaction.status === "pending" && styles.statusPending),
                  },
                },
              ]}
            />

            {/* Close Button */}
            <PrimaryButton
              text="Close"
              onPress={onClose}
              primary={false}
            />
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
  closeButton: {
    width: 32,
    height: 32,
    borderRadius: 1332,
    backgroundColor: "#3e415a",
    alignItems: "center",
    justifyContent: "center",
  },
  closeIcon: {
    fontSize: 18,
    color: "#efefef",
  },
  content: {
    paddingHorizontal: 16,
    paddingBottom: 24,
  },
  amountSection: {
    alignItems: "center",
    gap: 24,
    marginBottom: 32,
  },
  tokenIcon: {
    width: 60,
    height: 60,
    borderRadius: 30,
  },
  valueWrapper: {
    alignItems: "center",
    gap: 8,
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
  tokenAmount: {
    flexDirection: "row",
    gap: 8,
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
  closeButtonBottom: {
    backgroundColor: "#3e415a",
    paddingVertical: 16,
    paddingHorizontal: 58,
    borderRadius: 9999,
    alignItems: "center",
    justifyContent: "center",
  },
  closeButtonText: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 16,
    color: "#efefef",
    lineHeight: 22,
  },
})

export default TransactionDetailsModal
