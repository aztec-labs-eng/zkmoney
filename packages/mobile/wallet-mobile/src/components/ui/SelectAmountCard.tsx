import { View, Text, StyleSheet, TouchableOpacity, TextInput, Keyboard } from "react-native"
import { ArrowPath } from "@/assets/images/me"
import { Token } from "@/utils/types"
import { useState, useMemo } from "react"
import { TokenSelector } from "./TokenSelector"
import { TokenDropdownModal } from "./TokenDropdownModal"

interface SelectAmountCardProps {
  selectedToken: Token | null
  onAmountChange?: (usdAmount: string, tokenAmount: string) => void
  tokens?: Token[]
  onTokenChange?: (token: Token) => void
  showBalance?: boolean
}

export const SelectAmountCard = ({
  selectedToken,
  onAmountChange,
  tokens,
  onTokenChange,
  showBalance = false,
}: SelectAmountCardProps) => {
  const [editingUsd, setEditingUsd] = useState(true)
  const [usdAmount, setUsdAmount] = useState("")
  const [tokenAmount, setTokenAmount] = useState("")
  const [showTokenDropdown, setShowTokenDropdown] = useState(false)

  // TODO: have conversion rate available from API
  const ethToUsd = 2100 // Mock conversion rate

  const tokenFormatter = useMemo(
    () =>
      new Intl.NumberFormat("en-US", {
        maximumFractionDigits: 5,
        maximumSignificantDigits: 5,
        useGrouping: false,
      }),
    [],
  )

  // Meant ot be displayed to five sig figs or decimals, whatever is sooner
  const formatTokenAmount = (value: number) => {
    if (!isFinite(value)) {
      return ""
    }

    let formatted = tokenFormatter.format(value)

    if (formatted.includes(".")) {
      formatted = formatted.replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "")
    }

    return formatted
  }

  const handleSwap = () => {
    setEditingUsd(!editingUsd)
  }

  const handleUsdChange = (text: string) => {
    setUsdAmount(text)
    if (selectedToken && text) {
      const usd = parseFloat(text)
      if (!isNaN(usd)) {
        const tokens = usd / ethToUsd
        const tokenStr = formatTokenAmount(tokens)
        setTokenAmount(tokenStr)
        onAmountChange?.(text, tokenStr)
      }
    } else {
      setTokenAmount("")
      onAmountChange?.("", "")
    }
  }

  const handleToggleDropdown = () => {
    if (tokens && onTokenChange) {
      setShowTokenDropdown(!showTokenDropdown)
    }
  }

  const handleSelectToken = (token: Token) => {
    onTokenChange?.(token)
    // Reset amounts when token changes
    setUsdAmount("")
    setTokenAmount("")
    onAmountChange?.("", "")
    // Close dropdown after selection
    setShowTokenDropdown(false)
  }

  const handleTokenAmountChange = (text: string) => {
    setTokenAmount(text)
    if (selectedToken && text) {
      const tokens = parseFloat(text)
      if (!isNaN(tokens)) {
        const usd = tokens * ethToUsd
        const usdStr = usd.toFixed(2)
        setUsdAmount(usdStr)
        onAmountChange?.(usdStr, text)
      }
    } else {
      setUsdAmount("")
      onAmountChange?.("", "")
    }
  }

  return (
    <>
      {/* Amount Card */}
      <View style={styles.amountCard}>
        {/* Left: Token Info */}
        <View style={styles.tokenSection}>
          <TokenSelector
            selectedToken={selectedToken}
            onPress={handleToggleDropdown}
            showBalance={showBalance}
            isOpen={showTokenDropdown}
          />

          {/* Token Dropdown - appears inline below selector */}
          {tokens && (
            <TokenDropdownModal
              visible={showTokenDropdown}
              tokens={tokens}
              selectedToken={selectedToken}
              onSelectToken={handleSelectToken}
              onClose={() => setShowTokenDropdown(false)}
            />
          )}
        </View>

        {/* Right: Amount Input */}
        <View style={styles.amountSection}>
          <View style={styles.amountInputWrapper}>
            {editingUsd ? (
              <>
                <TextInput
                  style={[
                    styles.amountInput,
                    usdAmount.length > 6 && {
                      fontSize: Math.max(14, 20 - (usdAmount.length - 6) * 1.5),
                    },
                  ]}
                  value={usdAmount}
                  onChangeText={handleUsdChange}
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
                    usdAmount.length > 6 && {
                      fontSize: Math.max(14, 20 - (usdAmount.length - 6) * 1.5),
                    },
                  ]}
                >
                  USD
                </Text>
              </>
            ) : (
              <>
                <TextInput
                  style={[
                    styles.amountInput,
                    tokenAmount.length > 6 && {
                      fontSize: Math.max(14, 20 - (tokenAmount.length - 6) * 1.5),
                    },
                  ]}
                  value={tokenAmount}
                  onChangeText={handleTokenAmountChange}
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
                    tokenAmount.length > 6 && {
                      fontSize: Math.max(14, 20 - (tokenAmount.length - 6) * 1.5),
                    },
                  ]}
                >
                  {selectedToken?.symbol}
                </Text>
              </>
            )}
          </View>
          <Text style={styles.convertedAmount}>
            ~{editingUsd ? tokenAmount || "0" : usdAmount || "0"}{" "}
            {editingUsd ? selectedToken?.symbol : "USD"}
          </Text>
        </View>

        {/* Swap Button */}
        <TouchableOpacity style={styles.swapButton} onPress={handleSwap} activeOpacity={0.7}>
          <ArrowPath />
        </TouchableOpacity>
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
  tokenName: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 20,
    color: "#efefef",
    lineHeight: 24,
  },
  tokenSection: {
    flexShrink: 0,
    gap: 8,
    position: "relative",
    minWidth: 120,
  },
  tokenHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  tokenIcon: {
    width: 24,
    height: 24,
    borderRadius: 30,
  },
  tokenIconWrapper: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: "#3e415a",
    alignItems: "center",
    justifyContent: "center",
  },
  balanceText: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 14,
    color: "#9ca3af",
    lineHeight: 18.9,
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
  convertedAmount: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 14,
    color: "#9ca3af",
    lineHeight: 18.9,
    height: 19,
  },
  swapButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#111534",
    alignItems: "center",
    justifyContent: "center",
  },
})
