import { Token } from "@/utils/types"
import React, { useState } from "react"
import {
  View,
  Text,
  StyleSheet,
} from "react-native"
import { SendFlowHeader } from "../Send/SendFlowHeader"
import { NetworkBanner } from "../ui/NetworkBanner"
import { SelectAmountCard } from "../ui/SelectAmountCard"
import { PrimaryButton } from "../ui"
import { Feather } from "@expo/vector-icons"

interface FaucetAmountSelectionProps {
  visible: boolean
  onClose: () => void
  onNext: (usdAmount: number, tokenAmount: number) => void
  onBack: () => void
  selectedToken: Token | null
  standalone?: boolean
}

export const FaucetAmountSelection = ({
  onClose,
  onNext,
  onBack,
  selectedToken,
}: FaucetAmountSelectionProps) => {
  const [amount, setAmount] = useState({ usd: "", token: "" })

  const handleAmountChange = (usdAmount: string, tokenAmount: string) => {
    setAmount({ usd: usdAmount, token: tokenAmount })
  }

  const handleNext = () => {
    onNext(parseFloat(amount.usd) || 0, parseFloat(amount.token) || 0)
  }

  return (
    <>
      <SendFlowHeader
        onClose={onClose}
        onBack={onBack}
        title="Enter Amount"
        backButton={true}
      />

      {/* Content */}
      <View style={styles.content}>
        <View style={styles.networkBannerContainer}>
          <NetworkBanner networkName="Testnet" />
        </View>

        <Text style={styles.sectionTitle}>Enter Amount</Text>
        <SelectAmountCard
          selectedToken={selectedToken}
          onAmountChange={handleAmountChange}
          showBalance={false}
        />
      </View>

      <View style={styles.buttonWrapper}>
        <PrimaryButton
          text="Next"
          primary={true}
          onPress={handleNext}
          icon={<Feather name="arrow-right" size={24} color="white" />}
          iconPosition="right"
        />
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  content: {
    flex: 1,
    paddingHorizontal: 16,
    paddingBottom: 40,
  },
  networkBannerContainer: {
    paddingVertical: 32,
  },
  sectionTitle: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 18,
    color: "#efefef",
    letterSpacing: 0.3,
    lineHeight: 24.3,
    marginBottom: 24,
  },
  buttonWrapper: {
    paddingHorizontal: 16,
    paddingBottom: 24,
  },
})
