import React, { useState } from "react"
import { Modal, StyleSheet, View } from "react-native"
import { EnterRecipientAndTokenModal } from "./EnterRecipientAndTokenModal"
import { TransactionCompletionModal } from "./TransactionCompletionModal"
import { SafeAreaView } from "react-native-safe-area-context"
import { Asset } from "@obsidion/front-core"

interface SendFlowModalProps {
  visible: boolean
  ethAsset: Asset | null
  onClose: () => void
  onSendComplete?: () => void
}

export const SendFlowModal = ({ visible, ethAsset, onClose, onSendComplete }: SendFlowModalProps) => {
  const [step, setStep] = useState<"enterRecipientAndAmount" | "summary">(
    "enterRecipientAndAmount",
  )
  const [recipientAddress, setRecipientAddress] = useState("")
  const [transactionAmount, setTransactionAmount] = useState({ usd: 0, token: 0 })

  const handleNextAfterRecipientAndAmount = (
    address: string,
    usdAmount?: number,
    tokenAmount?: number,
  ) => {
    setRecipientAddress(address)
    if (usdAmount !== undefined && tokenAmount !== undefined) {
      setTransactionAmount({ usd: usdAmount, token: tokenAmount })
      setStep("summary")
    }
  }

  const handleBackToRecipientAndAmount = () => {
    setStep("enterRecipientAndAmount")
  }

  const handleClose = () => {
    setStep("enterRecipientAndAmount")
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
        <SafeAreaView style={styles.modalContainer} edges={["bottom"]}>
          {step === "enterRecipientAndAmount" && (
            <EnterRecipientAndTokenModal
              visible={true}
              onClose={handleClose}
              onNext={handleNextAfterRecipientAndAmount}
              ethAsset={ethAsset}
              standalone={false}
            />
          )}

          {step === "summary" && (
            <TransactionCompletionModal
              visible={true}
              onClose={handleClose}
              onSend={() => onSendComplete?.()}
              onBack={handleBackToRecipientAndAmount}
              ethAsset={ethAsset}
              recipientAddress={recipientAddress}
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
