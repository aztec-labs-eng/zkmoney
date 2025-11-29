import React, { useState } from "react"
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  ScrollView,
  Alert,
  Keyboard,
  TouchableWithoutFeedback,
} from "react-native"
import { TimeRewind, Edit } from "@/assets/images/me"
import { PrimaryButton, AddressInput, AddressDisplay } from "@/components/ui"
import { Contact, Token } from "@/utils/types"
import { SendFlowHeader } from "./SendFlowHeader"
import { RecentContactCard } from "../ui/RecentContactCard"
import Icon from "react-native-vector-icons/Feather"
import { SelectAmountCard } from "../ui/SelectAmountCard"
import { recentWallets as mockRecentWallets } from "@/utils/MockData"

type SendStep = "recipient" | "amount"

interface EnterRecipientModalProps {
  visible: boolean
  onClose: () => void
  onNext: (recipientAddress: string, usdAmount?: number, tokenAmount?: number) => void
  onBack: () => void
  selectedToken: Token | null
  tokens?: Token[]
  onTokenChange?: (token: Token) => void
  recipientName?: string
  standalone?: boolean
}

export const EnterRecipientAndTokenModal = ({
  visible,
  onClose,
  onNext,
  onBack,
  selectedToken,
  tokens,
  onTokenChange,
  recipientName,
  standalone = true,
}: EnterRecipientModalProps) => {
  const [step, setStep] = useState<SendStep>("recipient")
  const [recipientAddress, setRecipientAddress] = useState("")
  const [isValidAddress, setIsValidAddress] = useState(false)
  const [usdAmount, setUsdAmount] = useState("")
  const [tokenAmount, setTokenAmount] = useState("")

  // Using mock data for now - TODO: Wire to real recent contacts from useAddressBook
  const recentWallets: Contact[] = mockRecentWallets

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
    return usd && token && usd > 0 && token > 0 && token <= (selectedToken?.balances.total || 0)
  }

  const handleNextFromRecipient = () => {
    if (!recipientAddress) {
      Alert.alert("Error", "Please enter a recipient address")
      return
    }
    if (!isValidAddress) {
      Alert.alert("Invalid Address", "Please enter a valid Ethereum address")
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

  const handleSelectRecentWallet = (contact: Contact) => {
    setRecipientAddress(contact.address)
    setIsValidAddress(true)
  }

  const handleEditRecipient = () => {
    setStep("recipient")
  }

  const content = (
    <TouchableWithoutFeedback onPress={() => Keyboard.dismiss()}>
      <>
        <SendFlowHeader
          onClose={onClose}
          onBack={step === "recipient" ? onBack : handleBackFromAmount}
          title={step === "recipient" ? `Send ${selectedToken?.symbol || ""} To` : "Enter Amount"}
        />

        {step === "recipient" ? (
          <ScrollView
            style={styles.content}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {/* Address Input */}
            <AddressInput
              onChange={handleAddressChange}
              value={recipientAddress}
              label="To: "
              pasteButtonText={true}
            />

            {/* Recent Wallets - Only show when no valid address is entered */}
            {!isValidAddress && (
              <View style={styles.recentWalletsSection}>
                <View style={styles.recentWalletsHeader}>
                  <TimeRewind />
                  <Text style={styles.recentWalletsTitle}>Recent Wallets</Text>
                </View>

                <View style={styles.recentWalletsList}>
                  {recentWallets.map((contact: Contact, index: number) => (
                    <TouchableOpacity
                      key={index}
                      style={styles.recentWalletItem}
                      onPress={() => handleSelectRecentWallet(contact)}
                      activeOpacity={0.7}
                    >
                      <RecentContactCard contact={contact} />
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            )}
          </ScrollView>
        ) : (
          <View style={styles.amountContent}>
            <AddressDisplay
              name={recipientName}
              address={recipientAddress}
              onEdit={handleEditRecipient}
              editIcon={<Edit />}
            />
            <SelectAmountCard
              selectedToken={selectedToken}
              onAmountChange={handleAmountChange}
              tokens={tokens}
              onTokenChange={onTokenChange}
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
  recentWalletsSection: {
    gap: 24,
  },
  recentWalletsHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  clockIcon: {
    fontSize: 20,
  },
  recentWalletsTitle: {
    fontFamily: "Inter",
    fontWeight: "600",
    fontSize: 18,
    color: "#efefef",
    letterSpacing: 0.3,
    lineHeight: 24.3,
  },
  recentWalletsList: {
    gap: 24,
  },
  recentWalletItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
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
