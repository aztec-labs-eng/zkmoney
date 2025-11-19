import React, { useState, useEffect } from "react"
import { View, Text, StyleSheet, Modal, Alert } from "react-native"
import { getAlias, truncateMiddle } from "@/utils/helpers"
import { PrimaryButton } from "@/components/ui"
import { Token, TransactionEnum, TransactionState } from "@/utils/types"
import { SendFlowHeader } from "./SendFlowHeader"
import { TRUNCATE_LENGTH } from "@/utils/constants"
import DetailsCard from "../ui/DetailsCard"
import { SummaryHeader } from "../ui/SummaryHeader"
import {
  useAccountContext,
  useAssetContext,
  useTokenAction,
  Token as TokenSDK,
} from "@obsidion/front-core"
import { Visibility } from "@obsidion/sdk"
import { provingProgress, ProvingStage } from "@aztec/foundation/proving-progress"

interface TransactionSummaryModalProps {
  visible: boolean
  onClose: () => void
  onSend: () => void
  onBack: () => void
  selectedToken: Token | null
  recipientAddress: string
  recipientName?: string
  usdAmount: number
  tokenAmount: number
  standalone?: boolean
}

export const TransactionCompletionModal = ({
  visible,
  onClose,
  onSend,
  onBack,
  selectedToken,
  recipientAddress,
  usdAmount,
  tokenAmount,
  standalone = true,
}: TransactionSummaryModalProps) => {
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { sendToken } = useTokenAction(tokenService)
  const [transactionState, setTransactionState] = useState<TransactionState>(
    TransactionEnum.Summary,
  )
  const [buttonAreaHeight, setButtonAreaHeight] = useState<number | null>(null)
  const [provingStage, setProvingStage] = useState<ProvingStage | null>(null)
  const [stageStartTime, setStageStartTime] = useState<number | null>(null)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)

  // TODO: Calculate real network fees
  const networkFee = 0.15

  // Listen to proving progress events
  useEffect(() => {
    const handleStageStart = ({ stage, startTime }: { stage: ProvingStage; startTime: number }) => {
      console.log(`[TransactionCompletionModal] Stage started: ${stage}`)
      setProvingStage(stage)
      setStageStartTime(startTime)
      setElapsedSeconds(0)
    }

    const handleStageComplete = ({ stage }: { stage: ProvingStage }) => {
      console.log(`[TransactionCompletionModal] Stage completed: ${stage}`)
      // Could add completion handling if needed
    }

    provingProgress.on("stage-start", handleStageStart)
    provingProgress.on("stage-complete", handleStageComplete)

    return () => {
      provingProgress.off("stage-start", handleStageStart)
      provingProgress.off("stage-complete", handleStageComplete)
    }
  }, [])

  // Update elapsed time counter
  useEffect(() => {
    if (!stageStartTime || !provingStage) return

    const interval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - stageStartTime) / 1000)
      setElapsedSeconds(elapsed)
    }, 1000)

    return () => clearInterval(interval)
  }, [stageStartTime, provingStage])

  // Helper to get stage display text
  const getStageText = (stage: ProvingStage | null): string => {
    if (!stage) return ""

    switch (stage) {
      case "simulating":
        return `Simulating transaction... ${elapsedSeconds}s`
      case "witness-generation":
        return `Generating witnesses... ${elapsedSeconds}s`
      case "proving":
        return `Generating proof... ${elapsedSeconds}s`
      case "mining":
        return "Submitting to network..."
      default:
        return ""
    }
  }

  const handleSend = async () => {
    console.log("handleSend")
    if (!selectedToken || !obsidionAccount || !tokenService) {
      Alert.alert("Error", "Account, token, or token service not available")
      return
    }

    console.log("selectedToken: ", selectedToken)
    // console.log("obsidionAccount: ", obsidionAccount)

    setTransactionState(TransactionEnum.Sending)

    try {
      // Construct compatible Token object for front-core
      const token: TokenSDK = {
        address: selectedToken.address,
        name: selectedToken.name,
        symbol: selectedToken.symbol,
        decimals: selectedToken.decimals,
      }

      // Check actual private balance before sending
      try {
        const balances = await tokenService.getBalances([token], undefined, Visibility.PRIVATE)
        const actualPrivateBalance = balances?.[selectedToken.address]?.privateBalance || 0

        // console.log(
        //     `[BALANCE CHECK] Private balance for ${selectedToken.symbol}: ${actualPrivateBalance} ${selectedToken.symbol}`,
        //   )
        //   console.log(`[BALANCE CHECK] Attempting to send: ${tokenAmount} ${selectedToken.symbol}`)
        //   console.log(`[BALANCE CHECK] Mock balance shown in UI: ${selectedToken.balances.private}`)

        if (actualPrivateBalance === 0) {
          Alert.alert(
            "Insufficient Balance",
            `You don't have any ${selectedToken.symbol} in your private balance. Please use the faucet first or wait for previous transactions to sync.`,
          )
          setTransactionState(TransactionEnum.Summary)
          return
        }

        if (actualPrivateBalance < tokenAmount) {
          Alert.alert(
            "Insufficient Balance",
            `You only have ${actualPrivateBalance} ${selectedToken.symbol} but trying to send ${tokenAmount} ${selectedToken.symbol}`,
          )
          setTransactionState(TransactionEnum.Summary)
          return
        }
      } catch (balanceError) {
        console.error("[BALANCE CHECK] Failed to fetch balance:", balanceError)
      }

      // Pass the decimal amount as string - TokenService will handle conversion to base units
      const amountStr = tokenAmount.toString()
      console.log(`Sending ${amountStr} ${selectedToken.symbol} to ${recipientAddress}`)

      // Call the real send function
      const result = await sendToken(
        token,
        recipientAddress, // recipient address as string
        amountStr, // amount as decimal string (e.g., "0.001")
        Visibility.PRIVATE, // source view
        Visibility.PRIVATE, // destination view
      )

      console.log("result: ", result)
      if (result) {
        // Small delay to ensure UI updates before awaiting txPromise
        await new Promise((resolve) => setTimeout(resolve, 100))

        console.log("[TransactionCompletionModal] Waiting for transaction to mine...")
        // Wait for the transaction to actually complete
        await result.txPromise
        console.log("[TransactionCompletionModal] Transaction mined! Emitting mining complete")
        provingProgress.emitStageComplete("mining")
        setTransactionState(TransactionEnum.Success)
        onSend() // Call only after successful transaction
      } else {
        setTransactionState(TransactionEnum.Failed)
      }
    } catch (error) {
      console.error("Send transaction error:", error)
      setTransactionState(TransactionEnum.Failed)
      Alert.alert(
        "Error",
        `Transaction failed: ${error instanceof Error ? error.message : "Unknown error"}`,
      )
    }
  }

  const handleClose = () => {
    setTransactionState(TransactionEnum.Summary)
    onClose()
  }

  const getTitle = () => {
    switch (transactionState) {
      case TransactionEnum.Sending:
        return "Sending..."
      case TransactionEnum.Success:
        return "Tokens Sent"
      case TransactionEnum.Failed:
        return "Transaction Failed"
      default:
        return "Summary"
    }
  }

  const content = (
    <>
      {/* Header */}
      <SendFlowHeader
        onClose={handleClose}
        onBack={transactionState === TransactionEnum.Summary ? onBack : undefined}
        title={getTitle()}
        backButton={transactionState === TransactionEnum.Summary}
      />

      {/* Proving status text */}
      {transactionState === TransactionEnum.Sending && provingStage && (
        <Text style={styles.statusText}>{getStageText(provingStage)}</Text>
      )}
      {/* {<Text style={styles.statusText}>{"status..."}</Text>} */}

      <SummaryHeader
        selectedToken={selectedToken}
        usdAmount={usdAmount}
        tokenAmount={tokenAmount}
        state={transactionState}
      />

      <View style={styles.detailsWrapper}>
        <DetailsCard
          items={[
            {
              label: "To",
              value: (
                <View style={styles.detailValue}>
                  <Text style={styles.detailBold}>{getAlias(recipientAddress, "recipient")} </Text>
                  <Text style={styles.detailNormal}>
                    ({truncateMiddle(recipientAddress, TRUNCATE_LENGTH)})
                  </Text>
                </View>
              ),
            },
            {
              label: "Network",
              value: "Aztec Testnet",
            },
            {
              label: "Network Fee",
              value: `USD ${networkFee.toFixed(2)}`,
            },
          ]}
        />
      </View>

      {/* Button */}
      <View
        style={[
          styles.buttonWrapper,
          transactionState === TransactionEnum.Sending && buttonAreaHeight !== null
            ? { height: buttonAreaHeight }
            : null,
        ]}
        onLayout={(event) => {
          if (transactionState !== TransactionEnum.Sending) {
            setButtonAreaHeight(event.nativeEvent.layout.height)
          }
        }}
      >
        {transactionState !== TransactionEnum.Sending ? (
          <PrimaryButton
            text={transactionState === TransactionEnum.Success ? "Close" : "Send"}
            primary={true}
            onPress={transactionState === TransactionEnum.Success ? handleClose : handleSend}
          />
        ) : (
          buttonAreaHeight !== null && <View style={styles.buttonPlaceholder} />
        )}
      </View>
    </>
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
  statusText: {
    fontFamily: "Inter",
    fontSize: 14,
    color: "#9ca3af",
    textAlign: "center",
    marginBottom: 8,
    paddingHorizontal: 16,
  },
  detailValue: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
  },
  detailsWrapper: {
    paddingHorizontal: 16,
  },
  detailBold: {
    fontFamily: "Inter",
    fontSize: 16,
    color: "#efefef",
    fontWeight: "700",
    lineHeight: 24,
    letterSpacing: -0.176,
  },
  detailNormal: {
    fontFamily: "Inter",
    fontSize: 16,
    color: "#efefef",
    fontWeight: "400",
    lineHeight: 24,
    letterSpacing: -0.176,
  },
  detailsCard: {
    backgroundColor: "#1c203d",
    borderRadius: 12,
    width: "100%",
    shadowColor: "#111534",
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.1,
    shadowRadius: 10,
    elevation: 10,
  },
  detailRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 16,
    gap: 32,
  },
  detailRowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: "#111534",
  },
  detailLabel: {
    fontFamily: "Inter",
    fontWeight: "500",
    fontSize: 16,
    color: "#9ca3af",
    lineHeight: 24,
  },
  detailValueBold: {
    fontFamily: "Inter",
    fontWeight: "700",
    fontSize: 16,
    color: "#efefef",
    letterSpacing: -0.176,
    lineHeight: 24,
  },
  recipientName: {
    fontFamily: "Inter",
    fontWeight: "700",
    fontSize: 16,
    color: "#efefef",
  },
  recipientAddress: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 16,
    color: "#efefef",
  },
  buttonWrapper: {
    paddingHorizontal: 16,
    paddingBottom: 40,
    paddingTop: 16,
  },
  buttonPlaceholder: {
    flex: 1,
  },
})
