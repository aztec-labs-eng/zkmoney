import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, StyleSheet, Alert } from "react-native"
import {
  useAccountContext,
  useBalance,
  useTransactions,
  useAssetContext,
  useTokenAction,
  Token as TokenSDK,
  TransactionService,
  getEstTime,
} from "@obsidion/front-core"
import { AUTH_TYPE, QueueStatus } from "@obsidion/sdk"
import { provingProgress } from "@aztec/pxe/proving-progress"
import {
  NativeHomeView,
  NativeAccountCreationView,
  NativeNewPaymentView,
  NativeSendFundsContactView,
  type CardData,
} from "../../modules/native-ui"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"

// ─── Hardcoded tag → address mapping ─────────────────────────────────────────

const TAG_TO_ADDRESS: Record<string, string> = {
  "@zk.mary": "0x15b7a9a3d3685e053bffec6bd35dfeb4beb2616831a8e93b65c0493bcb5b4138",
  "@zk.theo": "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12",
  "@zk.niall": "0x0827e1c11d75d31bcc3bd290573a496516a527a1ca8313f05c32340f9a64d2ff",
}

// ─── Account Creation ────────────────────────────────────────────────────────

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

// ─── Home with Account ───────────────────────────────────────────────────────

type SendStep = "amount" | "confirm" | "sending" | "success" | "failed"

interface SelectedContact {
  id: string
  name: string
  tag: string
}

function HomeWithAccount() {
  const { obsidionAccount } = useAccountContext()
  const { totalBalanceUsd, usdcAsset } = useBalance()
  const { tokenService } = useAssetContext()
  const { sendToken } = useTokenAction(tokenService)
  const { refresh: refreshTransactions } = useTransactions(obsidionAccount)
  const { setSheetVisible, setTabBarHidden } = useBottomSheet()

  // Modal visibility
  const [newPaymentVisible, setNewPaymentVisibleRaw] = useState(false)
  const [sendContactVisible, setSendContactVisibleRaw] = useState(false)

  const setNewPaymentVisible = useCallback((visible: boolean) => {
    setNewPaymentVisibleRaw(visible)
    setTabBarHidden(visible)
  }, [setTabBarHidden])

  const setSendContactVisible = useCallback((visible: boolean) => {
    setSendContactVisibleRaw(visible)
    setTabBarHidden(visible)
  }, [setTabBarHidden])


  // Send flow state
  const [sendStep, setSendStep] = useState<SendStep>("amount")
  const [selectedContact, setSelectedContact] = useState<SelectedContact | null>(null)
  const [enteredAmount, setEnteredAmount] = useState("")
  const [sendError, setSendError] = useState("")
  const [provingStage, setProvingStage] = useState("")
  const [provingElapsed, setProvingElapsed] = useState(0)
  const provingStartRef = useRef<number>(0)
  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Listen to proving progress events
  useEffect(() => {
    const handleStageStart = ({ stage, startTime }: { stage: string; startTime: number }) => {
      setProvingStage(stage)
      provingStartRef.current = startTime
      setProvingElapsed(0)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
      provingTimerRef.current = setInterval(() => {
        setProvingElapsed(Math.floor((Date.now() - provingStartRef.current) / 1000))
      }, 1000)
    }

    const handleStageComplete = ({ stage }: { stage: string }) => {
      if (stage === "mining") {
        setProvingStage("")
        if (provingTimerRef.current) clearInterval(provingTimerRef.current)
      }
    }

    const handleReset = () => {
      setProvingStage("")
      setProvingElapsed(0)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }

    provingProgress.on("stage-start", handleStageStart)
    provingProgress.on("stage-complete", handleStageComplete)
    provingProgress.on("reset", handleReset)

    return () => {
      provingProgress.off("stage-start", handleStageStart)
      provingProgress.off("stage-complete", handleStageComplete)
      provingProgress.off("reset", handleReset)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }
  }, [])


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

  // ─── Event Handlers ──────────────────────────────────────────────────────

  const handleAddFundsTap = useCallback(() => {
    setSheetVisible(true)
  }, [setSheetVisible])

  const handleSendFundsTap = useCallback(() => {
    setNewPaymentVisible(true)
  }, [])

  const handleNewPaymentBack = useCallback(() => {
    setNewPaymentVisible(false)
  }, [])

  const handleContactTap = useCallback(
    (event: { nativeEvent: { id: string; name: string; tag: string } }) => {
      const { id, name, tag } = event.nativeEvent
      setSelectedContact({ id, name, tag })
      setNewPaymentVisible(false)
      setSendStep("amount")
      setEnteredAmount("")
      setSendError("")
      setSendContactVisible(true)
    },
    [],
  )

  const handleAmountEntered = useCallback(
    (event: { nativeEvent: { amount: string } }) => {
      const { amount } = event.nativeEvent
      setEnteredAmount(amount)
      setSendStep("confirm")
    },
    [],
  )

  const handleSendBack = useCallback(() => {
    if (sendStep === "confirm") {
      setSendStep("amount")
    } else {
      // Back from amount → return to NewPayment
      setSendContactVisible(false)
      setNewPaymentVisible(true)
    }
  }, [sendStep])

  const handleSendDone = useCallback(() => {
    setSendContactVisible(false)
    setNewPaymentVisible(false)
    setSendStep("amount")
    setSelectedContact(null)
    setEnteredAmount("")
    setSendError("")
    refreshTransactions()
  }, [refreshTransactions])

  const handleRetry = useCallback(() => {
    setSendStep("confirm")
    setSendError("")
  }, [])

  // ─── Send Execution ──────────────────────────────────────────────────────

  const handleConfirmSend = useCallback(async () => {
    if (!usdcAsset || !obsidionAccount || !tokenService || !selectedContact) {
      Alert.alert("Error", "Account, token, or token service not available")
      return
    }

    setSendStep("sending")
    setSendError("")

    const transactionService = TransactionService.getInstance()
    let queueId: string | undefined

    try {
      queueId = await transactionService.startTrackingTx(
        "send",
        await getEstTime(240000),
        tokenService,
      )

      const token: TokenSDK = {
        address: usdcAsset.address,
        name: usdcAsset.name,
        symbol: usdcAsset.symbol,
        decimals: usdcAsset.decimals,
      }

      const recipientAddress = TAG_TO_ADDRESS[selectedContact.tag]
      if (!recipientAddress) {
        throw new Error(`Unknown contact tag: ${selectedContact.tag}`)
      }

      const result = await sendToken(token, recipientAddress, enteredAmount)

      if (result) {
        const txHash = await result.txHash

        if (txHash && queueId) {
          transactionService.recordTransaction(queueId, txHash, "send", {
            token: {
              address: usdcAsset.address,
              name: usdcAsset.name,
              symbol: usdcAsset.symbol,
              decimals: usdcAsset.decimals,
              logo: usdcAsset.logo,
              amount: parseFloat(enteredAmount),
              price: usdcAsset.price,
            },
            recipient: recipientAddress,
          })
        }

        await result.txPromise
        provingProgress.emitStageComplete("mining")

        if (queueId) {
          transactionService.completeTransaction(queueId, QueueStatus.SUCCESS, txHash)
        }

        setSendStep("success")
        setTimeout(handleSendDone, 2000)
      } else {
        provingProgress.emitReset()
        if (queueId) {
          transactionService.completeTransaction(queueId, QueueStatus.FAILED, "Send returned null")
        }
        setSendError("Transaction returned no result")
        setSendStep("failed")
      }
    } catch (error) {
      console.error("Send transaction error:", error)
      provingProgress.emitReset()
      if (queueId) {
        transactionService.completeTransaction(
          queueId,
          QueueStatus.FAILED,
          error instanceof Error ? error.message : "Unknown error",
        )
      }
      setSendError(error instanceof Error ? error.message : "Unknown error")
      setSendStep("failed")
    }
  }, [usdcAsset, obsidionAccount, tokenService, selectedContact, enteredAmount, sendToken, handleSendDone])

  // ─── Render ──────────────────────────────────────────────────────────────

  return (
    <View style={styles.container}>
      <NativeHomeView
        style={StyleSheet.absoluteFill}
        cards={cards}
        onAddFundsTap={handleAddFundsTap}
        onSendFundsTap={handleSendFundsTap}
      />

      <NativeNewPaymentView
        style={StyleSheet.absoluteFill}
        pointerEvents={newPaymentVisible ? "auto" : "none"}
        visible={newPaymentVisible}
        onBack={handleNewPaymentBack}
        onContactTap={handleContactTap}
        onNewContactTap={() => {}}
        onGoToContactsTap={() => {}}
        onPaymentMethodTap={() => {}}
        onDepositTap={() => {}}
      />

      <NativeSendFundsContactView
        style={StyleSheet.absoluteFill}
        pointerEvents={sendContactVisible ? "auto" : "none"}
        visible={sendContactVisible}
        contactName={selectedContact?.name ?? ""}
        contactTag={selectedContact?.tag ?? ""}
        step={sendStep}
        amount={enteredAmount}
        fee="Free (sponsored)"
        errorMessage={sendError}
        provingStage={provingStage}
        provingElapsed={provingElapsed}
        onBack={handleSendBack}
        onAmountEntered={handleAmountEntered}
        onConfirmTap={handleConfirmSend}
        onDone={handleSendDone}
        onRetry={handleRetry}
      />

    </View>
  )
}

// ─── Root ────────────────────────────────────────────────────────────────────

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
