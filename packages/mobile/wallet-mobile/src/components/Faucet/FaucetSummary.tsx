import React, { useState } from "react"
import { View, Text, StyleSheet, Alert } from "react-native"
import { PrimaryButton } from "@/components/ui"
import { Token, TransactionEnum, TransactionState } from "@/utils/types"
import { SendFlowHeader } from "../Send/SendFlowHeader"
import DetailsCard from "../ui/DetailsCard"
import { SummaryHeader } from "../ui/SummaryHeader"
import { truncateMiddle } from "@/utils/helpers"
import { TRUNCATE_LENGTH } from "@/utils/constants"
import {
  useAccountContext,
  useAssetContext,
  useFaucet,
  ASSET_CONSTANTS,
} from "@obsidion/front-core"
import { ContractService, Visibility } from "@obsidion/sdk"

interface FaucetSummaryProps {
  visible: boolean
  onClose: () => void
  onRequest: () => void
  onBack: () => void
  selectedToken: Token | null
  usdAmount: number
  tokenAmount: number
  standalone?: boolean
}

export const FaucetSummary = ({
  onClose,
  onRequest,
  onBack,
  selectedToken,
  usdAmount,
  tokenAmount,
}: FaucetSummaryProps) => {
  const { obsidionAccount } = useAccountContext()
  const { tokenService, loadAssets } = useAssetContext()
  const { getFaucet } = useFaucet(tokenService)
  const [transactionState, setTransactionState] = useState<TransactionState>(
    TransactionEnum.Summary,
  )

  const handleRequest = async () => {
    if (!selectedToken || !obsidionAccount) {
      Alert.alert("Error", "Account or token not available")
      return
    }

    setTransactionState(TransactionEnum.Sending)
    onRequest()

    try {
      // Call the real faucet function with the selected token symbol
      const result = await getFaucet(selectedToken.symbol)

      if (result) {
        setTransactionState(TransactionEnum.Success)

        // Reload assets to show updated balance
        const weth = ASSET_CONSTANTS.WETH
        const wethAddr = await ContractService.getInstance().getContractAddress("WETH")

        if (wethAddr) {
          await loadAssets({
            bypassLoadingCheck: true,
            onlyPrivateOrPublic: Visibility.PRIVATE,
            tokensToUpdateBalance: [
              {
                address: wethAddr.toString(),
                symbol: weth.symbol,
                decimals: weth.decimals,
                name: weth.name,
              },
            ],
          })
        }
      } else {
        setTransactionState(TransactionEnum.Failed)
      }
    } catch (error) {
      console.error("Faucet error:", error)
      setTransactionState(TransactionEnum.Failed)
      Alert.alert(
        "Error",
        `Faucet failed: ${error instanceof Error ? error.message : "Unknown error"}`,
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
        return "Adding Assets..."
      case TransactionEnum.Success:
        return "Faucet Tokens Added"
      case TransactionEnum.Failed:
        return "Transaction Failed"
      default:
        return "Summary"
    }
  }

  if (!obsidionAccount) {
    return null
  }

  const accountAddress = obsidionAccount.getAddress().toString()

  return (
    <>
      <SendFlowHeader
        onClose={handleClose}
        onBack={transactionState === TransactionEnum.Summary ? onBack : undefined}
        title={getTitle()}
        backButton={transactionState === TransactionEnum.Summary}
      />

      {/* Content */}
      <View style={styles.content}>
        <SummaryHeader
          selectedToken={selectedToken}
          usdAmount={usdAmount}
          tokenAmount={tokenAmount}
          state={transactionState}
        />
        <View style={styles.detailsSection}>
          <DetailsCard
            items={[
              {
                label: "Account",
                value: (
                  <View style={styles.detailValue}>
                    <Text style={styles.detailBold}>Mobile Account</Text>
                    <Text style={styles.detailNormal}>
                      ({truncateMiddle(accountAddress, TRUNCATE_LENGTH)})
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
      </View>

      <View style={styles.buttonWrapper}>
        {transactionState === TransactionEnum.Summary ? (
          <PrimaryButton text="Add Faucet Tokens" primary={true} onPress={handleRequest} />
        ) : transactionState === TransactionEnum.Success ||
          transactionState === TransactionEnum.Failed ? (
          <PrimaryButton text="Close" primary={false} onPress={handleClose} />
        ) : null}
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  content: {
    flex: 1,
    paddingHorizontal: 16,
    paddingVertical: 40,
  },
  detailsSection: {
    gap: 16,
  },
  detailValue: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  detailBold: {
    fontFamily: "Inter",
    fontWeight: "700",
    fontSize: 16,
    color: "#ffffff",
    letterSpacing: -0.176,
    lineHeight: 24,
  },
  detailNormal: {
    fontFamily: "Inter",
    fontWeight: "400",
    fontSize: 14,
    color: "#ffffff",
  },
  buttonWrapper: {
    paddingHorizontal: 16,
    paddingBottom: 16,
  },
})
