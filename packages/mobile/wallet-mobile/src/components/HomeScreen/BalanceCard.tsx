import { View, StyleSheet, Text, TouchableOpacity, Alert, ActivityIndicator } from "react-native"
import * as Clipboard from "expo-clipboard"
import { Eye, Copy } from "@/assets/images/me"
import { formatNumber, truncateMiddle } from "@/utils/helpers"

interface BalanceCardProps {
  balanceUsd: number
  address: string
  loading?: boolean
}

export const BalanceCard = ({ balanceUsd, address, loading }: BalanceCardProps) => {
  const currency = "USD"

  const handleCopyAddress = async () => {
    await Clipboard.setStringAsync(address)
    Alert.alert("Copied!", "Address copied to clipboard")
  }

  return (
    <View style={styles.balanceCard}>
      <View style={styles.balanceHeader}>
        <Text style={styles.balanceLabel}>Total Balance</Text>
        <Eye />
      </View>

      <View style={styles.balanceAmount}>
        {loading ? (
          <ActivityIndicator size="large" color="#5b5fc7" style={styles.loadingIndicator} />
        ) : (
          <>
            <Text style={styles.dollarSign}>$</Text>
            <Text style={styles.amount}>{formatNumber(balanceUsd, 2, true)}</Text>
            <Text style={styles.currency}>{currency.toUpperCase()}</Text>
          </>
        )}
      </View>

      <TouchableOpacity style={styles.addressFrame} onPress={handleCopyAddress} activeOpacity={0.7}>
        <Text style={styles.addressText}>{truncateMiddle(address)}</Text>
        <Copy />
      </TouchableOpacity>
    </View>
  )
}

const styles = StyleSheet.create({
  balanceCard: {
    backgroundColor: "#1C203D",
    borderRadius: 12,
    paddingHorizontal: 24,
    paddingVertical: 32,
    alignItems: "center",
    gap: 12,
  },
  balanceHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  balanceLabel: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 14,
    color: "#9ca3af",
    letterSpacing: -0.154,
    lineHeight: 21,
  },
  balanceAmount: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "center",
    gap: 10,
    minHeight: 48,
  },
  loadingIndicator: {
    paddingVertical: 4,
  },
  dollarSign: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 40,
    color: "#efefef",
  },
  amount: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 40,
    color: "#efefef",
  },
  currency: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 14,
    color: "#9ca3af",
    letterSpacing: -0.154,
    lineHeight: 21,
    paddingBottom: 4,
  },
  addressFrame: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#7962ff",
  },
  addressText: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 16,
    color: "#7962ff",
    letterSpacing: -0.176,
    lineHeight: 24,
  },
})
