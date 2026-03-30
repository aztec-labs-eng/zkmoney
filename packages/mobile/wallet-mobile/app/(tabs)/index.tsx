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
  ASSET_CONSTANTS,
  Transaction,
} from "@obsidion/front-core"
import { AUTH_TYPE, QueueStatus, ContractService } from "@obsidion/sdk"
import { provingProgress } from "@aztec/pxe/proving-progress"
import {
  NativeHomeView,
  NativeNewPaymentView,
  NativeContactPaymentHistoryView,
  NativeSendFundsContactView,
  NativeOnboardingView,
  type CardData,
} from "../../modules/native-ui"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"

// ─── Hardcoded tag → address mapping ─────────────────────────────────────────

const TAG_TO_ADDRESS: Record<string, string> = {
  "@zk.mary": "0x15b7a9a3d3685e053bffec6bd35dfeb4beb2616831a8e93b65c0493bcb5b4138",
  "@zk.theo": "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12",
  "@zk.niall": "0x0827e1c11d75d31bcc3bd290573a496516a527a1ca8313f05c32340f9a64d2ff",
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
  const { tokenService, loadAssets } = useAssetContext()
  const { sendToken } = useTokenAction(tokenService)
  const { transactions, refresh: refreshTransactions } = useTransactions(obsidionAccount)
  const { setSheetVisible, setTabBarHidden } = useBottomSheet()

  // Modal visibility
  const [newPaymentVisible, setNewPaymentVisibleRaw] = useState(false)
  const [contactHistoryVisible, setContactHistoryVisibleRaw] = useState(false)
  const [sendContactVisible, setSendContactVisibleRaw] = useState(false)

  const setNewPaymentVisible = useCallback(
    (visible: boolean) => {
      setNewPaymentVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  const setContactHistoryVisible = useCallback(
    (visible: boolean) => {
      setContactHistoryVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  const setSendContactVisible = useCallback(
    (visible: boolean) => {
      setSendContactVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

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
        id: "balance",
        label: "USDC",
        title: `$${parseFloat(totalBalanceUsd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        description: "Available balance",
        step: 1,
        totalSteps: 2,
        titleSize: 48,
      },
      {
        id: "claim-tag",
        label: "zk.money",
        title: "Claim your\nfree @tag",
        description: "Your unique handle for payments",
        step: 2,
        totalSteps: 2,
        hasImage: true,
        imageName: "onboarding-diamond",
        hasGradientBackground: true,
      },
    ],
    [totalBalanceUsd],
  )

  // ─── Contact Transaction History ─────────────────────────────────────────

  const contactTransactionsJson = useMemo(() => {
    if (!selectedContact) return "[]"
    const contactAddress = TAG_TO_ADDRESS[selectedContact.tag]
    if (!contactAddress) return "[]"

    const filtered = transactions.filter((tx: Transaction) => {
      if (!("token" in tx) || !tx.token) return false
      const isSend = tx.action === "send"
      const toAddr = isSend && "to" in tx ? (tx as any).to : undefined
      const fromAddr = !isSend && "from" in tx ? (tx as any).from : undefined
      return toAddr === contactAddress || fromAddr === contactAddress
    })

    return JSON.stringify(
      filtered.map((tx: Transaction) => ({
        id: (tx as any).txHash || (tx as any).queueId || String(tx.timestamp),
        type: tx.action === "send" ? "sent" : "received",
        label: selectedContact.name,
        amount: (tx as any).token?.amount ?? 0,
        symbol: (tx as any).token?.symbol ?? "USDC",
        price: (tx as any).token?.price ?? 1,
        timestamp: tx.timestamp,
        status: tx.status,
      })),
    )
  }, [selectedContact, transactions])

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
      setContactHistoryVisible(true)
    },
    [],
  )

  const handleContactHistoryBack = useCallback(() => {
    setContactHistoryVisible(false)
    setNewPaymentVisible(true)
  }, [])

  const handleContactHistorySend = useCallback(() => {
    setContactHistoryVisible(false)
    setSendStep("amount")
    setEnteredAmount("")
    setSendError("")
    setSendContactVisible(true)
  }, [])

  const handleAmountEntered = useCallback((event: { nativeEvent: { amount: string } }) => {
    const { amount } = event.nativeEvent
    setEnteredAmount(amount)
    setSendStep("confirm")
  }, [])

  const handleSendBack = useCallback(() => {
    if (sendStep === "confirm") {
      setSendStep("amount")
    } else {
      // Back from amount → return to contact payment history
      setSendContactVisible(false)
      setContactHistoryVisible(true)
    }
  }, [sendStep])

  const handleSendDone = useCallback(async () => {
    setSendContactVisible(false)
    setNewPaymentVisible(false)
    setSendStep("amount")
    setSelectedContact(null)
    setEnteredAmount("")
    setSendError("")
    refreshTransactions()

    const usdc = ASSET_CONSTANTS.USDC
    const usdcAddr = await ContractService.getInstance().getContractAddress("USDC")
    if (usdcAddr) {
      loadAssets({
        bypassLoadingCheck: true,
        tokensToUpdateBalance: [
          {
            address: usdcAddr.toString(),
            symbol: usdc.symbol,
            decimals: usdc.decimals,
            name: usdc.name,
          },
        ],
      })
    }
  }, [refreshTransactions, loadAssets])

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
  }, [
    usdcAsset,
    obsidionAccount,
    tokenService,
    selectedContact,
    enteredAmount,
    sendToken,
    handleSendDone,
  ])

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

      <NativeContactPaymentHistoryView
        style={StyleSheet.absoluteFill}
        pointerEvents={contactHistoryVisible ? "auto" : "none"}
        visible={contactHistoryVisible}
        contactName={selectedContact?.name ?? ""}
        contactTag={selectedContact?.tag ?? ""}
        transactions={contactTransactionsJson}
        onBack={handleContactHistoryBack}
        onSend={handleContactHistorySend}
        onRequest={() => {}}
        onMoreTap={() => {}}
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

// ─── Onboarding ─────────────────────────────────────────────────────────────

const STEPS = ["splash", "page1", "page2", "page3", "login", "createAccount", "claimTag"] as const

function OnboardingFlow() {
  const { createAccount, setObsidionAccount } = useAccountContext()
  const { setTabBarHidden } = useBottomSheet()
  const [stepIndex, setStepIndex] = useState(0)
  const [isCreating, setIsCreating] = useState(false)
  const [creationStatus, setCreationStatus] = useState("")
  const [creationError, setCreationError] = useState("")

  const currentStep = STEPS[stepIndex]

  useEffect(() => {
    setTabBarHidden(true)
    return () => setTabBarHidden(false)
  }, [setTabBarHidden])

  const handleNext = useCallback(() => {
    if (stepIndex < STEPS.length - 1) {
      setStepIndex((i) => i + 1)
    }
  }, [stepIndex])

  const handleSkip = useCallback(() => {
    const createIdx = STEPS.indexOf("createAccount")
    setStepIndex(createIdx)
  }, [])

  const handleCreateAccount = useCallback(async () => {
    if (isCreating) return
    setIsCreating(true)
    setCreationError("")
    setCreationStatus("Creating account...")
    try {
      const account = await createAccount(
        false,
        AUTH_TYPE.WEB_AUTHN,
        setCreationStatus,
        "Mobile Account",
      )
      if (account) {
        setObsidionAccount(account)
        const claimIdx = STEPS.indexOf("claimTag")
        setStepIndex(claimIdx)
      }
    } catch (err) {
      setCreationError(err instanceof Error ? err.message : "Account creation failed")
    } finally {
      setIsCreating(false)
    }
  }, [isCreating, createAccount, setObsidionAccount])

  const handleMaybeLater = useCallback(() => {
    // Account is already created — the useAccountContext will detect it
    // and HomeTab will re-render showing HomeWithAccount
  }, [])

  return (
    <NativeOnboardingView
      style={StyleSheet.absoluteFill}
      step={currentStep}
      isCreating={isCreating}
      creationStatus={creationStatus}
      creationError={creationError}
      onNext={handleNext}
      onSkip={handleSkip}
      onCreateAccount={handleCreateAccount}
      onClaimTag={() => {}}
      onMaybeLater={handleMaybeLater}
    />
  )
}

// ─── Root ────────────────────────────────────────────────────────────────────

export default function HomeTab() {
  const { accountExists, obsidionAccount } = useAccountContext()

  if (!accountExists || !obsidionAccount) {
    return <OnboardingFlow />
  }

  return <HomeWithAccount />
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#070908",
  },
})
