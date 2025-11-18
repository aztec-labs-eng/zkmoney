import { Image, View, Text, StyleSheet } from "react-native"
import { Token, TransactionEnum, TransactionState } from "@/utils/types"
import { resolveImageSource } from "@/utils/helpers"
import { GreenComplete } from "@/assets/images/me/GreenComplete"
import { SpinningLoader } from "./SpinningLoader"
import { RedFailed } from "@/assets/images/me/RedFailed"

interface SummaryHeaderProps {
  selectedToken: Token | null
  usdAmount: number
  tokenAmount: number
  state?: TransactionState
  onEdit?: () => void
}

export const SummaryHeader = ({
  selectedToken,
  usdAmount,
  tokenAmount,
  state = TransactionEnum.Summary,
}: SummaryHeaderProps) => {
  if (!selectedToken) return null

  // TODO: Make currency dynamic based on user preferences
  const fiatCurrency = "USD"
  const fiatCurrencyIcon = "$"

  return (
    <View style={styles.content}>
      {/* Icon */}
      {state === TransactionEnum.Sending && <SpinningLoader />}

      {state === TransactionEnum.Success && (
        <View style={styles.successIconContainer}>
          <GreenComplete />
        </View>
      )}

      {state === TransactionEnum.Failed && (
        <View style={styles.successIconContainer}>
          <RedFailed />
        </View>
      )}

      {state === TransactionEnum.Summary && (
        <View style={styles.tokenIconContainer}>
          <Image
            source={
              resolveImageSource(selectedToken?.logo) ??
              require("@/assets/images/me/obsidion-logo.png")
            }
            style={styles.tokenIcon}
          />
        </View>
      )}

      {/* Amount Display */}
      <View style={styles.amountSection}>
        <View style={styles.mainAmountWrapper}>
          <Text style={styles.currencySymbol}>{fiatCurrencyIcon}</Text>
          <Text style={styles.mainAmount}>{usdAmount.toFixed(2)}</Text>
          <Text style={styles.currencyLabel}>{fiatCurrency}</Text>
        </View>
        <Text style={styles.convertedAmount}>
          ~{tokenAmount.toPrecision(6)} {selectedToken?.symbol}
        </Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  content: {
    flex: 1,
    paddingHorizontal: 16,
    alignItems: "center",
    gap: 32,
  },
  tokenIconContainer: {
    width: 60,
    height: 60,
    borderRadius: 30,
    overflow: "hidden",
  },
  tokenIcon: {
    width: "100%",
    height: "100%",
  },
  successIconContainer: {
    width: 60,
    height: 60,
    alignItems: "center",
    justifyContent: "center",
  },
  successIcon: {
    width: 66,
    height: 66,
  },
  amountSection: {
    alignItems: "center",
    gap: 8,
  },
  mainAmountWrapper: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
  },
  currencySymbol: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 32,
    color: "#efefef",
    lineHeight: 32,
  },
  mainAmount: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 32,
    color: "#efefef",
    lineHeight: 32,
  },
  currencyLabel: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 14,
    color: "#efefef",
    letterSpacing: -0.154,
    lineHeight: 21,
    paddingBottom: 4,
  },
  convertedAmount: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 14,
    color: "#9ca3af",
    letterSpacing: -0.154,
    lineHeight: 21,
  },
})
