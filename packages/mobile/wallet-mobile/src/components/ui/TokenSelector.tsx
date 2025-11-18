import { View, Text, StyleSheet, TouchableOpacity, Image } from "react-native"
import { Token } from "@/utils/types"
import { Feather } from "@expo/vector-icons"
import { resolveImageSource } from "@/utils/helpers"

interface TokenSelectorProps {
  selectedToken: Token | null
  onPress: () => void
  showBalance?: boolean
}

interface TokenSelectorProps {
  selectedToken: Token | null
  onPress: () => void
  showBalance?: boolean
  isOpen?: boolean
}

export const TokenSelector = ({ selectedToken, onPress, showBalance = false, isOpen = false }: TokenSelectorProps) => {
  if (!selectedToken) return null

  return (
    <View style={styles.container}>
      <TouchableOpacity
        style={[styles.tokenHeader]}
        onPress={onPress}
        activeOpacity={0.7}
      >
        <Image
          source={resolveImageSource(selectedToken?.logo) ?? require("@/assets/images/me/obsidion-logo.png")}
          style={styles.tokenIcon}
        />
        <View style={styles.tokenNameContainer}>
          <Text style={styles.tokenName}>{(selectedToken?.symbol).slice(0, 3)}</Text>
        </View>
        <View style={styles.chevronContainer}>
          <Feather name={isOpen ? "chevron-up" : "chevron-down"} size={16} color="#9ca3af" />
        </View>
      </TouchableOpacity>

      {showBalance && (
        <Text style={styles.balanceText} numberOfLines={1} ellipsizeMode="tail">
          Balance: {selectedToken?.balances.total.toPrecision(6)}
        </Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    display: "flex",
    paddingHorizontal: 8,
    paddingVertical: 2,
    gap: 12,
    borderRadius: 8,
    width: "100%",
    height: 75,
  },
  tokenNameContainer: {
    paddingLeft: 2,
    gap: 4,
  },
  tokenHeader: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#31354F",
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    height: 44,
  },
  chevronContainer: {
    width: 24,
    height: 24,
    justifyContent: "center",
    alignItems: "center",
  },
  tokenIcon: {
    width: 24,
    height: 24,
    borderRadius: 30,
  },
  tokenName: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 20,
    color: "#efefef",
    lineHeight: 24,
  },
  balanceText: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 14,
    color: "#9ca3af",
    lineHeight: 18.9,
    paddingLeft: 12,
    height: 19,
  },
})
