/**
 * WithdrawFlowNative — Self-contained L2→L1 withdraw flow with an imperative
 * ref API.
 *
 * Owns the address-entry sheet + the withdraw-funds screen, the three-step
 * state machine (via useWithdrawFlow), and the startup
 * `WithdrawalTrackingService.resumeAll()` effect. Parents drive the flow
 * through a ref:
 *
 *     const withdrawRef = useRef<WithdrawFlowHandle>(null)
 *     withdrawRef.current?.openForLinkedWallet({ address, alias })
 *     withdrawRef.current?.openSendToL1()
 *
 * Sibling pattern to SendFundsLinkNative / ClaimPaylinkNative — mount once
 * at the root of the home tab's JSX, hand out a ref, and leave call sites
 * unaware of the internal state machine.
 */

import React, { forwardRef, useImperativeHandle } from "react"
import { StyleSheet } from "react-native"

import {
  NativeAddressEntrySheetView,
  NativeOnchainWithdrawView,
  NativeWithdrawFundsView,
  type NativeOnchainWithdrawRecentWallet,
} from "../../../modules/native-ui"
import { useWithdrawIntegration } from "./useWithdrawIntegration"
import type { WithdrawFlowHandle } from "./types"

export type { WithdrawFlowHandle } from "./types"

export interface WithdrawFlowNativeProps {
  /**
   * Current L2 balance in token units (USDC). Used to drive the amount
   * screen's balance display + Max button gate. The `withdrawEnabled` gate
   * on the WalletHistory Withdraw button is computed by the parent from
   * the same value — this prop is for the amount screen only.
   */
  balance: number
  /**
   * Optional pre-formatted balance label. Falls back to `${balance.toFixed(2)} USDC`.
   */
  balanceDisplay?: string
  /**
   * ETA copy rendered on the confirm screen's "Estimated time" row. Will be
   * replaced by a network-conditional string once the NETWORK enum is wired through.
   */
  etaText?: string
  recentWallets?: NativeOnchainWithdrawRecentWallet[]
  currentUserName?: string
  currentUserHandle?: string
}

export const WithdrawFlowNative = forwardRef<WithdrawFlowHandle, WithdrawFlowNativeProps>(
  (
    {
      balance,
      balanceDisplay,
      etaText = "~15 minutes",
      recentWallets = [],
      currentUserName = "You",
      currentUserHandle = "@",
    },
    ref,
  ) => {
    const integration = useWithdrawIntegration({ balance })

    useImperativeHandle(
      ref,
      () => ({
        openForLinkedWallet: integration.openForLinkedWallet,
        openSendToL1: integration.openSendToL1,
        retry: integration.retry,
        openExplorer: integration.openExplorer,
      }),
      [integration],
    )

    const {
      withdrawFlow,
      addressSheetVisible,
      onchainWithdrawVisible,
      addressSheetTitle,
      addressSheetSubtitle,
      handleAddressSheetDismiss,
      handleAddressSheetSubmit,
      handleOnchainWithdrawBack,
      handleOnchainWithdrawSubmit,
      prefillAddress,
      prefillAlias,
      prefillProvenance,
      withdrawFundsVisible,
      handleWithdrawBack,
      handleWithdrawAmountEntered,
      handleWithdrawConfirm,
      handleWithdrawDone,
      handleWithdrawRetry,
    } = integration

    const resolvedBalanceDisplay = balanceDisplay ?? `${balance.toFixed(2)} USDC`
    const recentWalletsJson = JSON.stringify(recentWallets)

    return (
      <>
        <NativeOnchainWithdrawView
          style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
          pointerEvents={onchainWithdrawVisible ? "auto" : "none"}
          visible={onchainWithdrawVisible}
          recentWallets={recentWalletsJson}
          balance={resolvedBalanceDisplay}
          balanceRaw={balance}
          tokenSymbol="USDC"
          etaText={etaText}
          prefillAddress={prefillAddress}
          prefillAlias={prefillAlias}
          prefillProvenance={prefillProvenance}
          onBack={handleOnchainWithdrawBack}
          onSubmit={handleOnchainWithdrawSubmit}
        />

        <NativeAddressEntrySheetView
          style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
          pointerEvents={addressSheetVisible ? "auto" : "none"}
          visible={addressSheetVisible}
          title={addressSheetTitle}
          subtitle={addressSheetSubtitle}
          onDismiss={handleAddressSheetDismiss}
          onSubmit={handleAddressSheetSubmit}
        />

        <NativeWithdrawFundsView
          style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
          pointerEvents={
            withdrawFundsVisible && withdrawFlow.step !== "success" ? "auto" : "none"
          }
          visible={withdrawFundsVisible && withdrawFlow.step !== "success"}
          recipientAddress={withdrawFlow.recipient ?? ""}
          recipientAlias={withdrawFlow.recipientAlias}
          recipientProvenance={withdrawFlow.recipientProvenance}
          step={withdrawFlow.step === "idle" ? "amount" : withdrawFlow.step}
          amount={withdrawFlow.amount}
          balance={resolvedBalanceDisplay}
          balanceRaw={balance}
          tokenSymbol={withdrawFlow.tokenSymbol}
          etaText={etaText}
          errorMessage={withdrawFlow.errorMessage}
          provingStage={withdrawFlow.provingStage}
          provingElapsed={withdrawFlow.provingElapsed}
          l1TxHash={withdrawFlow.l1TxHash}
          currentUserName={currentUserName}
          currentUserHandle={currentUserHandle}
          onBack={handleWithdrawBack}
          onAmountEntered={handleWithdrawAmountEntered}
          onConfirmTap={handleWithdrawConfirm}
          onDone={handleWithdrawDone}
          onRetry={handleWithdrawRetry}
        />
      </>
    )
  },
)

WithdrawFlowNative.displayName = "WithdrawFlowNative"
