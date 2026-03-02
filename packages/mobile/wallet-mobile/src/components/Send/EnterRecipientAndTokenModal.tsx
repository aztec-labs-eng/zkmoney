import React, { useState } from "react"
import {
  View,
  Text,
  StyleSheet,
  Modal,
  ScrollView,
  Alert,
  Keyboard,
  TouchableWithoutFeedback,
} from "react-native"
import { Edit } from "@/assets/images/me"
import { PrimaryButton, AddressInput, AddressDisplay } from "@/components/ui"
import { SendFlowHeader } from "./SendFlowHeader"
import Icon from "react-native-vector-icons/Feather"
import { SelectAmountCard } from "../ui/SelectAmountCard"
import { Asset, validateAddress } from "@obsidion/front-core"
import { displaySymbol } from "@/utils/helpers"

type SendStep = "recipient" | "amount"

interface EnterRecipientModalProps {
  visible: boolean
  onClose: () => void
  onNext: (recipientAddress: string, usdAmount?: number, tokenAmount?: number) => void
  ethAsset: Asset | null
  standalone?: boolean
}

export const EnterRecipientAndTokenModal = ({
  visible,
  onClose,
  onNext,
  ethAsset,
  standalone = true,
}: EnterRecipientModalProps) => {
  const [step, setStep] = useState<SendStep>("recipient")
  const [recipientAddress, setRecipientAddress] = useState("")
  const [isValidAddress, setIsValidAddress] = useState(false)
  const [usdAmount, setUsdAmount] = useState("")
  const [tokenAmount, setTokenAmount] = useState("")

  const handleAddressChange = (address: string, isValid: boolean) => {
    setRecipientAddress(address)
    setIsValidAddress(isValid)
  }

  const handleAmountChange = (usd: string, token: string) => {
    setUsdAmount(usd)
    setTokenAmount(token)
  }

  const isValidAmount = () => {
    const usd = parseFloat(usdAmount)
    const token = parseFloat(tokenAmount)
    const maxBalance = ethAsset?.privateBalance ?? 0
    return usd && token && usd > 0 && token > 0 && token <= maxBalance
  }

  const handleNextFromRecipient = () => {
    if (!recipientAddress) {
      Alert.alert("Error", "Please enter a recipient address")
      return
    }
    if (!isValidAddress) {
      Alert.alert("Invalid Address", "Please enter a valid address")
      return
    }
    setStep("amount")
  }

  const handleNextFromAmount = () => {
    const usd = parseFloat(usdAmount)
    const token = parseFloat(tokenAmount)
    if (isValidAmount()) {
      onNext(recipientAddress, usd, token)
    }
  }

  const handleBackFromAmount = () => {
    setStep("recipient")
  }

  const handleEditRecipient = () => {
    setStep("recipient")
  }

  const symbol = displaySymbol(ethAsset?.symbol ?? "USDC")

  const content = (
    <TouchableWithoutFeedback onPress={() => Keyboard.dismiss()}>
      <>
        <SendFlowHeader
          onClose={onClose}
          onBack={step === "recipient" ? undefined : handleBackFromAmount}
          title={step === "recipient" ? `Send ${symbol} To` : "Enter Amount"}
        />

        {step === "recipient" ? (
          <ScrollView
            style={styles.content}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            <AddressInput
              onChange={handleAddressChange}
              value={recipientAddress}
              label="To: "
              pasteButtonText={true}
              validateAddress={validateAddress}
            />
          </ScrollView>
        ) : (
          <View style={styles.amountContent}>
            <AddressDisplay
              address={recipientAddress}
              onEdit={handleEditRecipient}
              editIcon={<Edit />}
            />
            <SelectAmountCard
              ethAsset={ethAsset}
              onAmountChange={handleAmountChange}
              showBalance={true}
            />
          </View>
        )}

        {/* Next Button */}
        <View style={styles.buttonWrapper}>
          <PrimaryButton
            text="Next"
            primary={true}
            onPress={step === "recipient" ? handleNextFromRecipient : handleNextFromAmount}
            disabled={
              step === "recipient" ? !recipientAddress || !isValidAddress : !isValidAmount()
            }
            icon={
              <Icon
                name="arrow-right"
                size={24}
                color={
                  step === "recipient"
                    ? !recipientAddress || !isValidAddress
                      ? "#9CA3AF"
                      : "white"
                    : !isValidAmount()
                      ? "#9CA3AF"
                      : "white"
                }
              />
            }
            iconPosition="right"
          />
        </View>
      </>
    </TouchableWithoutFeedback>
  )

  if (standalone) {
    return (
      <Modal visible={visible} transparent={true} animationType="slide" onRequestClose={onClose}>
        {content}
      </Modal>
    )
  }

  return content
}

const styles = StyleSheet.create({
  content: {
    flex: 1,
    paddingHorizontal: 16,
  },
  amountContent: {
    flex: 1,
    paddingHorizontal: 16,
    gap: 32,
  },
  buttonWrapper: {
    paddingHorizontal: 16,
    paddingBottom: 40,
    paddingTop: 16,
  },
})
