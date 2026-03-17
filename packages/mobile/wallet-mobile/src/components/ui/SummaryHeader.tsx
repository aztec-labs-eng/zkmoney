import { Image, View, Text, StyleSheet } from "react-native"
import { TransactionEnum, TransactionState } from "@/utils/types"
import { resolveImageSource } from "@/utils/helpers"
import { GreenComplete } from "@/assets/images/me/GreenComplete"
import { SpinningLoader } from "./SpinningLoader"
import { RedFailed } from "@/assets/images/me/RedFailed"

interface SummaryHeaderProps {
  symbol: string
  logo?: string
  usdAmount: number
  tokenAmount: number
  state?: TransactionState
}

export const SummaryHeader = ({
  symbol,
  logo,
  tokenAmount,
  state = TransactionEnum.Summary,
}: SummaryHeaderProps) => {
  return (
    <View style={styles.content}>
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

      {state === TransactionEnum.Summary && logo && (
        <View style={styles.tokenIconContainer}>
          <Image
            source={resolveImageSource(logo) ?? { uri: "obsidion-logo" }}
            style={styles.tokenIcon}
          />
        </View>
      )}

      <View style={styles.amountSection}>
        <View style={styles.mainAmountWrapper}>
          <Text style={styles.mainAmount}>{tokenAmount.toFixed(2)}</Text>
          <Text style={styles.currencyLabel}>{symbol}</Text>
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  content: {
    flex: 1,
    paddingHorizontal: 16,
    alignItems: "center",
    paddingTop: 16,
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
  amountSection: {
    alignItems: "center",
    gap: 8,
  },
  mainAmountWrapper: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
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
})
