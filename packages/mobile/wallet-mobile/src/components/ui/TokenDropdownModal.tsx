import { View, Text, StyleSheet, TouchableOpacity, Image } from "react-native"
import { Token } from "@/utils/types"
import { resolveImageSource } from "@/utils/helpers"

interface TokenDropdownModalProps {
  visible: boolean
  tokens: Token[]
  selectedToken: Token | null
  onSelectToken: (token: Token) => void
  onClose: () => void
}

export const TokenDropdownModal = ({
  visible,
  tokens,
  selectedToken,
  onSelectToken,
}: TokenDropdownModalProps) => {
  if (!visible) return null

  const handleSelectToken = (token: Token) => {
    onSelectToken(token)
  }

  return (
    <View style={styles.dropdownWrapper}>
      <View style={styles.dropdown}>
        {tokens
          .filter((token) => token.address !== selectedToken?.address)
          .map((token, index) => (
            <TouchableOpacity
              key={`${token.symbol}-${token.address}-${index}`}
              style={styles.tokenItem}
              onPress={() => handleSelectToken(token)}
              activeOpacity={0.7}
            >
              <Image
                source={resolveImageSource(token.logo) ?? require("@/assets/images/me/obsidion-logo.png")}
                style={styles.tokenIcon}
              />
              <Text style={styles.tokenSymbol}>{token.symbol}</Text>
            </TouchableOpacity>
          ))}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  dropdownWrapper: {
    position: "absolute",
    top: 50,
    left: 0,
    right: 0,
    zIndex: 1000,
  },
  dropdown: {
    backgroundColor: "#2A2F4D",
    borderRadius: 12,
    padding: 8,
    gap: 4,
  },
  tokenItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
  },
  tokenIcon: {
    width: 24,
    height: 24,
    borderRadius: 12,
  },
  tokenSymbol: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 16,
    color: "#efefef",
    lineHeight: 20,
  },
})
