import { View, Text, StyleSheet, Image } from "react-native"
import { Asset } from "@obsidion/front-core"
import { resolveImageSource, displaySymbol } from "@/utils/helpers"

interface TokenSelectorProps {
  ethAsset: Asset | null
  showBalance?: boolean
}

export const TokenSelector = ({ ethAsset, showBalance = false }: TokenSelectorProps) => {
  if (!ethAsset) return null

  const symbol = displaySymbol(ethAsset.symbol)

  return (
    <View style={styles.container}>
      <View style={styles.tokenHeader}>
        <Image
          source={resolveImageSource(ethAsset.logo) ?? { uri: "obsidion-logo" }}
          style={styles.tokenIcon}
        />
        <View style={styles.tokenNameContainer}>
          <Text style={styles.tokenName}>{symbol}</Text>
        </View>
      </View>

      {showBalance && (
        <Text style={styles.balanceText} numberOfLines={1} ellipsizeMode="tail">
          Balance: {ethAsset.privateBalance.toPrecision(6)}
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
