import React, { useState } from "react"
import { View, Text, StyleSheet, Modal, Alert } from "react-native"
import { truncateMiddle, displaySymbol } from "@/utils/helpers"
import { PrimaryButton } from "@/components/ui"
import { TransactionEnum, TransactionState } from "@/utils/types"
import { SendFlowHeader } from "./SendFlowHeader"
import { TRUNCATE_LENGTH } from "@/utils/constants"
import DetailsCard from "../ui/DetailsCard"
import { SummaryHeader } from "../ui/SummaryHeader"
import {
  useAccountContext,
  useAssetContext,
  useTokenAction,
  Asset,
  Token as TokenSDK,
  TransactionService,
  getEstTime,
} from "@obsidion/front-core"
import { Visibility, QueueStatus } from "@obsidion/sdk"
import { provingProgress } from "@aztec/foundation/proving-progress"
import { ProvingProgressToast } from "../ui/ProvingProgressToast"

interface TransactionSummaryModalProps {
  visible: boolean
  onClose: () => void
  onSend: () => void
  onBack: () => void
  ethAsset: Asset | null
  recipientAddress: string
  usdAmount: number
  tokenAmount: number
  standalone?: boolean
}

export const TransactionCompletionModal = ({
  visible,
  onClose,
  onSend,
  onBack,
  ethAsset,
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

  const handleSend = async () => {
    if (!ethAsset || !obsidionAccount || !tokenService) {
      Alert.alert("Error", "Account, token, or token service not available")
      return
    }

    setTransactionState(TransactionEnum.Sending)

    const transactionService = TransactionService.getInstance()
    let queueId: string | undefined

    try {
      queueId = await transactionService.startTrackingTx(
        "send",
        await getEstTime(240000),
        tokenService,
      )

      const token: TokenSDK = {
        address: ethAsset.address,
        name: ethAsset.name,
        symbol: ethAsset.symbol,
        decimals: ethAsset.decimals,
      }

      const amountStr = tokenAmount.toString()

      const result = await sendToken(
        token,
        recipientAddress,
        amountStr,
        Visibility.PRIVATE,
        Visibility.PRIVATE,
      )

      if (result) {
        const txHash = await result.txHash

        if (txHash && queueId) {
          transactionService.recordTransaction(queueId, txHash, "send", {
            token: {
              address: ethAsset.address,
              name: ethAsset.name,
              symbol: ethAsset.symbol,
              decimals: ethAsset.decimals,
              logo: ethAsset.logo,
              amount: tokenAmount,
              price: ethAsset.price,
            },
            recipient: recipientAddress,
          })
        }

        await result.txPromise
        provingProgress.emitStageComplete("mining")

        if (queueId) {
          transactionService.completeTransaction(queueId, QueueStatus.SUCCESS, txHash)
        }

        setTransactionState(TransactionEnum.Success)
        onSend()
      } else {
        provingProgress.emitReset()
        if (queueId) {
          transactionService.completeTransaction(queueId, QueueStatus.FAILED, "Send returned null")
        }
        setTransactionState(TransactionEnum.Failed)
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

  const symbol = displaySymbol(ethAsset?.symbol ?? "USDC")

  const content = (
    <>
      <SendFlowHeader
        onClose={handleClose}
        onBack={transactionState === TransactionEnum.Summary ? onBack : undefined}
        title={getTitle()}
        backButton={transactionState === TransactionEnum.Summary}
      />

      <SummaryHeader
        symbol={symbol}
        logo={ethAsset?.logo}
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
                  <Text style={styles.detailNormal}>
                    {truncateMiddle(recipientAddress, TRUNCATE_LENGTH)}
                  </Text>
                </View>
              ),
            },
            {
              label: "Network",
              value: "Aztec Testnet",
            },
          ]}
        />
      </View>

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

      <ProvingProgressToast />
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
  detailValue: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
  },
  detailsWrapper: {
    paddingHorizontal: 16,
  },
  detailNormal: {
    fontFamily: "Inter",
    fontSize: 16,
    color: "#efefef",
    fontWeight: "400",
    lineHeight: 24,
    letterSpacing: -0.176,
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
