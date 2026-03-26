import React, { useCallback, useMemo, useState } from "react"
import { View, StyleSheet, Alert } from "react-native"
import {
  useAccountContext,
  useBalance,
  useTransactions,
} from "@obsidion/front-core"
import { AUTH_TYPE } from "@obsidion/sdk"
import { NativeHomeView, NativeAccountCreationView, type CardData } from "../../modules/native-ui"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { SendFlowModal } from "../../src/components/Send"
import { ReceiveModal } from "../../src/components/Receive"

function AccountCreationView() {
  const { createAccount, setObsidionAccount } = useAccountContext()
  const [isCreating, setIsCreating] = useState(false)
  const [status, setStatus] = useState("")
  const [error, setError] = useState("")

  const handleCreate = useCallback(async () => {
    if (isCreating) return
    setIsCreating(true)
    setError("")
    setStatus("Creating account...")
    try {
      const account = await createAccount(false, AUTH_TYPE.WEB_AUTHN, setStatus, "Mobile Account")
      if (account) {
        setObsidionAccount(account)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Account creation failed")
    } finally {
      setIsCreating(false)
    }
  }, [isCreating, createAccount, setObsidionAccount])

  return (
    <NativeAccountCreationView
      style={StyleSheet.absoluteFill}
      isCreating={isCreating}
      status={status}
      progress={0}
      error={error}
      onCreateTap={handleCreate}
    />
  )
}

function HomeWithAccount() {
  const { obsidionAccount } = useAccountContext()
  const { totalBalanceUsd, usdcAsset } = useBalance()
  const { refresh: refreshTransactions } = useTransactions(obsidionAccount)
  const { setSheetVisible } = useBottomSheet()
  const [sendModalVisible, setSendModalVisible] = useState(false)
  const [receiveModalVisible, setReceiveModalVisible] = useState(false)

  const accountAddress = obsidionAccount?.getAddress().toString() ?? ""

  const cards: CardData[] = useMemo(
    () => [
      {
        id: "gem-1",
        label: "Private",
        title: "zkMoney",
        description: "Your privacy-first wallet",
        step: 1,
        totalSteps: 3,
        hasImage: true,
        imageName: "card-gem-1",
      },
      {
        id: "gem-2",
        label: "Secure",
        title: "zkMoney",
        description: "Zero-knowledge proofs",
        step: 2,
        totalSteps: 3,
        hasImage: true,
        imageName: "card-gem-2",
      },
      {
        id: "balance",
        label: "USDC",
        title: `$${parseFloat(totalBalanceUsd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        description: "Available balance",
        step: 3,
        totalSteps: 3,
        titleSize: 48,
      },
    ],
    [totalBalanceUsd],
  )

  const handleAddFundsTap = useCallback(() => {
    setSheetVisible(true)
  }, [setSheetVisible])

  const handleSendFundsTap = useCallback(() => {
    setSendModalVisible(true)
  }, [])

  return (
    <View style={styles.container}>
      <NativeHomeView
        style={StyleSheet.absoluteFill}
        cards={cards}
        onAddFundsTap={handleAddFundsTap}
        onSendFundsTap={handleSendFundsTap}
      />

      <SendFlowModal
        visible={sendModalVisible}
        ethAsset={usdcAsset}
        onClose={() => setSendModalVisible(false)}
        onSendComplete={async () => {
          refreshTransactions()
        }}
      />
      <ReceiveModal
        visible={receiveModalVisible}
        address={accountAddress}
        onClose={() => setReceiveModalVisible(false)}
      />
    </View>
  )
}

export default function HomeTab() {
  const { accountExists, obsidionAccount } = useAccountContext()

  if (!accountExists || !obsidionAccount) {
    return <AccountCreationView />
  }

  return <HomeWithAccount />
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#070908",
  },
})
