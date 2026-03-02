import { View, Text, StyleSheet, TextInput, Keyboard } from "react-native"
import { useState } from "react"
import { TokenSelector } from "./TokenSelector"
import { Asset } from "@obsidion/front-core"
import { displaySymbol } from "@/utils/helpers"

interface SelectAmountCardProps {
  ethAsset: Asset | null
  onAmountChange?: (usdAmount: string, tokenAmount: string) => void
  showBalance?: boolean
}

export const SelectAmountCard = ({
  ethAsset,
  onAmountChange,
  showBalance = false,
}: SelectAmountCardProps) => {
  const [amount, setAmount] = useState("")

  const symbol = displaySymbol(ethAsset?.symbol ?? "USDC")

  const handleAmountChange = (text: string) => {
    setAmount(text)
    if (text) {
      const parsed = parseFloat(text)
      if (!isNaN(parsed)) {
        const str = parsed.toFixed(2)
        onAmountChange?.(str, text)
      }
    } else {
      onAmountChange?.("", "")
    }
  }

  return (
    <>
      <View style={styles.amountCard}>
        <View style={styles.tokenSection}>
          <TokenSelector ethAsset={ethAsset} showBalance={showBalance} />
        </View>

        <View style={styles.amountSection}>
          <View style={styles.amountInputWrapper}>
            <TextInput
              style={[
                styles.amountInput,
                amount.length > 6 && {
                  fontSize: Math.max(14, 20 - (amount.length - 6) * 1.5),
                },
              ]}
              value={amount}
              onChangeText={handleAmountChange}
              keyboardType="numbers-and-punctuation"
              placeholder="0"
              placeholderTextColor="#9ca3af"
              returnKeyType="done"
              blurOnSubmit={true}
              onSubmitEditing={() => Keyboard.dismiss()}
            />
            <Text
              style={[
                styles.amountCurrency,
                amount.length > 6 && {
                  fontSize: Math.max(14, 20 - (amount.length - 6) * 1.5),
                },
              ]}
            >
              {symbol}
            </Text>
          </View>
        </View>
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  amountCard: {
    backgroundColor: "#1c203d",
    borderRadius: 12,
    padding: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 32,
  },
  tokenSection: {
    flexShrink: 0,
    gap: 8,
    position: "relative",
    minWidth: 120,
  },
  amountSection: {
    flex: 1,
    alignItems: "flex-end",
    gap: 8,
    minWidth: 0,
  },
  amountInputWrapper: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 30,
  },
  amountInput: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 20,
    color: "#efefef",
    textAlign: "right",
    minWidth: 40,
    maxWidth: 140,
  },
  amountCurrency: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 20,
    color: "#efefef",
    lineHeight: 30,
  },
})
