import { Token } from "@/utils/types"
import React, { useState } from "react"
import {
  Modal,
  StyleSheet,
  View,
} from "react-native"
import { SelectTokenModal } from "./SelectTokenModal"
import { EnterRecipientAndTokenModal } from "./EnterRecipientAndTokenModal"
import { TransactionCompletionModal } from "./TransactionCompletionModal"
import { SafeAreaView } from "react-native-safe-area-context"

interface SendFlowModalProps {
  visible: boolean
  tokens: Token[]
  recipientName?: string
  onClose: () => void
}

export const SendFlowModal = ({
  visible,
  tokens,
  recipientName,
  onClose,
}: SendFlowModalProps) => {
  const [step, setStep] = useState<
    "selectToken" | "enterRecipientAndAmount" | "summary"
  >("selectToken")
  const [selectedToken, setSelectedToken] = useState<Token | null>(null)
  const [recipientAddress, setRecipientAddress] = useState("")
  const [transactionAmount, setTransactionAmount] = useState({ usd: 0, token: 0 })

  const handleSelectToken = (token: Token) => {
    setSelectedToken(token)
    setStep("enterRecipientAndAmount")
  }

  const handleTokenChange = (token: Token) => {
    setSelectedToken(token)
    // Reset amounts when token changes
    setTransactionAmount({ usd: 0, token: 0 })
  }

  const handleBackToTokenSelect = () => {
    setStep("selectToken")
  }

  const handleNextAfterRecipientAndAmount = (address: string, usdAmount?: number, tokenAmount?: number) => {
    setRecipientAddress(address)
    if (usdAmount !== undefined && tokenAmount !== undefined) {
      setTransactionAmount({ usd: usdAmount, token: tokenAmount })
      setStep("summary")
    }
  }

  const handleBackToRecipientAndAmount = () => {
    setStep("enterRecipientAndAmount")
  }

  const handleSend = () => {
    // Transaction state is now handled within TransactionSummaryModal
  }

  const handleClose = () => {
    setStep("selectToken")
    setSelectedToken(null)
    setRecipientAddress("")
    setTransactionAmount({ usd: 0, token: 0 })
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
        {step === "selectToken" && (
          <SelectTokenModal
            visible={true}
            onClose={handleClose}
            tokens={tokens}
            onSelectToken={handleSelectToken}
            standalone={false}
          />
        )}

        {step === "enterRecipientAndAmount" && (
          <EnterRecipientAndTokenModal
            visible={true}
            onClose={handleClose}
            onNext={handleNextAfterRecipientAndAmount}
            onBack={handleBackToTokenSelect}
            selectedToken={selectedToken}
            tokens={tokens}
            onTokenChange={handleTokenChange}
            recipientName={recipientName}
            standalone={false}
          />
        )}

        {step === "summary" && (
          <TransactionCompletionModal
            visible={true}
            onClose={handleClose}
            onSend={handleSend}
            onBack={handleBackToRecipientAndAmount}
            selectedToken={selectedToken}
            recipientAddress={recipientAddress}
            recipientName={recipientName}
            usdAmount={transactionAmount.usd}
            tokenAmount={transactionAmount.token}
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
