import { Token } from "@/utils/types"
import React, { useState } from "react"
import {
  Modal,
  StyleSheet,
  View,
} from "react-native"
import { SelectFaucetToken } from "./SelectFaucetToken"
import { FaucetAmountSelection } from "./FaucetAmountSelection"
import { FaucetSummary } from "./FaucetSummary"
import { SafeAreaView } from "react-native-safe-area-context"

interface FaucetFlowModalProps {
  visible: boolean
  tokens: Token[]
  onClose: () => void
}

enum FaucetFlowStep {
  SelectToken = "selectToken",
  EnterAmount = "enterAmount",
  Summary = "summary"
}

export const FaucetFlowModal = ({
  visible,
  tokens,
  onClose,
}: FaucetFlowModalProps) => {
  const [step, setStep] = useState<
    FaucetFlowStep
  >(FaucetFlowStep.SelectToken)
  const [selectedToken, setSelectedToken] = useState<Token | null>(null)
  const [amount, setAmount] = useState({ usd: 0, token: 0 })

  const handleSelectToken = (token: Token) => {
    setSelectedToken(token)
    setStep(FaucetFlowStep.EnterAmount)
  }

  const handleBackToTokenSelect = () => {
    setStep(FaucetFlowStep.SelectToken)
    setSelectedToken(null)
    setAmount({ usd: 0, token: 0 })
  }

  const handleNextAfterAmount = (usdAmount: number, tokenAmount: number) => {
    setAmount({ usd: usdAmount, token: tokenAmount })
    setStep(FaucetFlowStep.Summary)
  }

  const handleBackToAmount = () => {
    setStep(FaucetFlowStep.EnterAmount)
  }

  const handleRequestTokens = () => {
    // Transaction state is now handled within FaucetSummary
  }

  const handleClose = () => {
    setStep(FaucetFlowStep.SelectToken)
    setSelectedToken(null)
    setAmount({ usd: 0, token: 0 })
    onClose()
  }

  return (
    <Modal
      visible={visible}
      transparent={true}
      animationType="slide"
      onRequestClose={handleClose}
    >
    <View style={styles.overlay}>
      <SafeAreaView style={styles.modalContainer} edges={['bottom']}>
        {step === FaucetFlowStep.SelectToken && (
          <SelectFaucetToken
            visible={true}
            onClose={handleClose}
            tokens={tokens}
            onSelectToken={handleSelectToken}
            standalone={false}
          />
        )}

        {step === FaucetFlowStep.EnterAmount && (
          <FaucetAmountSelection
            visible={true}
            onClose={handleClose}
            onNext={handleNextAfterAmount}
            onBack={handleBackToTokenSelect}
            selectedToken={selectedToken}
            standalone={false}
          />
        )}

        {step === FaucetFlowStep.Summary && (
          <FaucetSummary
            visible={true}
            onClose={handleClose}
            onRequest={handleRequestTokens}
            onBack={handleBackToAmount}
            selectedToken={selectedToken}
            usdAmount={amount.usd}
            tokenAmount={amount.token}
            standalone={false}
          />
        )}
      </SafeAreaView>
      </View>
    </Modal>
  )
}


const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(3, 3, 3, 0.8)",
    justifyContent: "flex-end",
  },
  modalContainer: {
    backgroundColor: "#111534",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    minHeight: "70%",
    maxHeight: "85%",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.5,
    shadowRadius: 20,
    elevation: 20,
  },
})
