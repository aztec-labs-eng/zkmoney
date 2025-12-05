import { Token } from "@/utils/types"
import React from "react"
import { View, Text, StyleSheet, TouchableOpacity, Image } from "react-native"
import { resolveImageSource } from "@/utils/helpers"
import Icon from "react-native-vector-icons/Feather"

interface TokenCardProps {
  token: Token
  onPress?: (token: Token) => void
  noBalance?: boolean
}

export const TokenCard = ({ token, onPress, noBalance = false }: TokenCardProps) => {
  const handlePress = () => {
    if (onPress) {
      onPress(token)
    }
  }

  const content = (
    <>
      <View style={styles.tokenLeft}>
        <Image
          source={resolveImageSource(token.logo) ?? { uri: "obsidion-logo" }}
          style={styles.tokenIcon}
        />
        <View style={styles.tokenInfo}>
          <Text style={styles.tokenName}>{token.name}</Text>
          <Text style={styles.tokenSymbol}>{token.symbol}</Text>
        </View>
      </View>
      <View style={styles.tokenRight}>
        {!noBalance ? (
          <>
            <Text style={styles.tokenFiatValue}>
              ${" "}
              {token.fiatValue.toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}{" "}
              USD
            </Text>
            <Text style={styles.tokenBalance}>
              {token.balances.total.toLocaleString("en-US", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </Text>
          </>
        ) : (
          <Icon name="chevron-right" size={24} color="#9ca3af" />
        )}
      </View>
    </>
  )

  if (onPress) {
    return (
      <TouchableOpacity style={styles.tokenItem} onPress={handlePress} activeOpacity={0.7}>
        {content}
      </TouchableOpacity>
    )
  }

  return <View style={styles.tokenItem}>{content}</View>
}

const styles = StyleSheet.create({
  tokenItem: {
    backgroundColor: "#1c203d",
    borderRadius: 12,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 16,
    shadowColor: "#111534",
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.1,
    shadowRadius: 10,
    elevation: 10,
  },
  tokenLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    flex: 1,
  },
  tokenIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
  },
  tokenInfo: {
    gap: 4,
  },
  tokenName: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 16,
    color: "#efefef",
    lineHeight: 24,
  },
  tokenSymbol: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 12,
    color: "#9ca3af",
    lineHeight: 16.2,
  },
  tokenRight: {
    alignItems: "flex-end",
    gap: 4,
    minWidth: 140,
  },
  tokenFiatValue: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 16,
    color: "#efefef",
    lineHeight: 24,
  },
  tokenBalance: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 12,
    color: "#9ca3af",
    lineHeight: 16.2,
  },
})
