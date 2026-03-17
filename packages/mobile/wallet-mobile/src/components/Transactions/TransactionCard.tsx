import { resolveImageSource, truncateMiddle, displaySymbol } from "@/utils/helpers"
import {
  Transaction,
  TokenTransaction,
  FaucetTransaction,
} from "@obsidion/front-core"
import { View, Image, Text, StyleSheet } from "react-native"

function isTokenOrFaucetTx(tx: Transaction): tx is TokenTransaction | FaucetTransaction {
  return "token" in tx && tx.token != null
}

const TransactionCard = ({ transaction }: { transaction: Transaction }) => {
  if (!isTokenOrFaucetTx(transaction)) return null

  const { token, status } = transaction
  const action = transaction.action
  const isSend = action === "send"
  const isFaucet = action === "faucet"
  const label = isFaucet ? "Faucet" : isSend ? "Sent" : "Received"
  const sign = isSend ? "-" : "+"
  const fiatAmount = token.amount * token.price
  const toOrFrom =
    isSend && "to" in transaction && transaction.to
      ? `To: ${truncateMiddle(transaction.to, 15)}`
      : isFaucet
        ? "Faucet drip"
        : ""

  return (
    <>
      <View style={styles.transactionLeft}>
        <Image
          source={resolveImageSource(token.logo) ?? { uri: "obsidion-logo" }}
          style={styles.transactionIcon}
        />
        <View style={styles.transactionInfo}>
          <Text style={styles.transactionType}>{label}</Text>
          {toOrFrom ? (
            <Text style={styles.transactionAddress}>{toOrFrom}</Text>
          ) : null}
        </View>
      </View>
      <View style={styles.transactionRight}>
        <Text
          style={[
            styles.transactionAmount,
            !isSend && styles.positiveAmount,
          ]}
        >
          {sign}$
          {fiatAmount.toLocaleString("en-US", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}
        </Text>
        <Text style={styles.transactionCrypto}>
          {token.amount.toFixed(3)} {displaySymbol(token.symbol)}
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
