import { resolveImageSource, truncateMiddle } from "@/utils/helpers"
import { Transaction } from "@/utils/types"
import { View, Image, Text, StyleSheet } from "react-native"

const TransactionCard = ({ transaction }: { transaction: Transaction }) => {
  return (
    <>
      <View style={styles.transactionLeft}>
        <Image
          source={resolveImageSource(transaction.token.logo) ?? { uri: "obsidion-logo" }}
          style={styles.transactionIcon}
        />
        <View style={styles.transactionInfo}>
          <Text style={styles.transactionType}>
            {transaction.type === "sent" ? "Sent" : "Received"}
          </Text>
          <Text style={styles.transactionAddress}>
            {transaction.type === "sent" ? "To" : "From"}:{" "}
            {truncateMiddle(transaction.token.address, 15)}
          </Text>
        </View>
      </View>
      <View style={styles.transactionRight}>
        <Text
          style={[
            styles.transactionAmount,
            transaction.type === "received" && styles.positiveAmount,
          ]}
        >
          {transaction.type === "sent" ? "-" : "+"}$
          {transaction.fiatAmount.toLocaleString("en-US", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}
        </Text>
        <Text style={styles.transactionCrypto}>
          {transaction.amount.toFixed(3)} {transaction.token.symbol}
        </Text>
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  transactionLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    flex: 1,
  },
  transactionIcon: {
    width: 44,
    height: 44,
    borderRadius: 999,
  },
  transactionInfo: {
    gap: 4,
  },
  transactionType: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 16,
    color: "#efefef",
    lineHeight: 24,
  },
  transactionAddress: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 12,
    color: "#9ca3af",
    lineHeight: 16.2,
  },
  transactionRight: {
    alignItems: "flex-end",
    gap: 4,
    minWidth: 100,
  },
  transactionAmount: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 16,
    color: "#efefef",
    lineHeight: 24,
  },
  positiveAmount: {
    color: "#33c677",
  },
  transactionCrypto: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 12,
    color: "#9ca3af",
    lineHeight: 16.2,
  },
})

export default TransactionCard
