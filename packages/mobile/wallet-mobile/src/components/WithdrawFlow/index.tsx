/**
 * WithdrawFlowNative — Self-contained L2→L1 withdraw flow with an imperative
 * ref API.
 *
 * Owns the recipient picker + address form (NativeOnchainWithdrawView), the
 * reused "Connect your mobile wallet" picker (NativeReceiveWalletPickerView),
 * the amount → confirm → sending (40s cancel countdown) → detail / failed
 * screen (NativeWithdrawFundsView), and the useWithdrawFlow state machine.
 * Parents drive the flow through a ref:
 *
 *     const withdrawRef = useRef<WithdrawFlowHandle>(null)
 *     withdrawRef.current?.openForLinkedWallet({ address, alias })
 *     withdrawRef.current?.openSendToL1()
 *
 * Sibling pattern to SendFundsLinkNative / ClaimPaylinkNative — mount once
 * at the root of the home tab's JSX, hand out a ref, and leave call sites
 * unaware of the internal state machine.
 */

import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import React, { forwardRef, useEffect, useImperativeHandle } from "react"
import { StyleSheet } from "react-native"

import {
  NativeOnchainWithdrawView,
  NativeReceiveWalletPickerView,
  NativeWithdrawFundsView,
  type NativeOnchainWithdrawRecentWallet,
} from "../../../modules/native-ui"
import { useWithdrawIntegration } from "./useWithdrawIntegration"
import type { WithdrawFlowHandle } from "./types"

export type { WithdrawFlowHandle } from "./types"

export interface WithdrawFlowNativeProps {
  /**
   * Current L2 balance in token units. Used to drive the amount
   * screen's balance display + Max button gate.
   */
  balance: number
  /** Optional pre-formatted balance label. Falls back to the amount plus the token symbol. */
  balanceDisplay?: string
  /** ETA copy rendered on the confirm + detail screens' "Estimated time" row. */
  etaText?: string
  recentWallets?: NativeOnchainWithdrawRecentWallet[]
  currentUserName?: string
  currentUserHandle?: string
  /**
   * expo-router path the external-wallet ("Connect your mobile wallet") deep-link
   * return should land on. The connect path launches a wallet app, which
   * re-foregrounds us via the bare `zkmoney://` redirect — that resolves to
   * the default (Home) tab, so a mount living off Home must arm a redirect back
   * to its own route (see `pendingWithdrawReturn` + `app/+native-intent.tsx`).
   * The Send-landing mount passes `/payments`; the Home-tab mount omits it (its
   * bare return already resolves to Home).
   */
  returnRoute?: string
  /**
   * Fires `true` whenever any withdraw surface (picker / form / wallet picker /
   * amount-confirm-detail) is open and `false` when they all close. The Home
   * tab (where this is mounted) feeds it into its single-writer tab-bar effect
   * so the bottom tab bar hides over the withdraw flow — same pattern as the
   * deposit flow. (The flow must NOT drive `setTabBarHidden` itself: a second
   * writer races the Home effect, which would otherwise re-show the bar.)
   */
  onActiveChange?: (active: boolean) => void
  /**
   * Fires after a saved L1 recipient is written or removed (edit-form save, a
   * named form submit, or a "Remove wallet?" confirm). Hosts wire it to their
   * `refreshL1WalletContacts` so the `recentWallets` prop reflects the change
   * immediately.
   */
  onRecentWalletsChanged?: () => void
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
      returnRoute,
      onActiveChange,
      onRecentWalletsChanged,
    },
    ref,
  ) => {
    const integration = useWithdrawIntegration({ balance, returnRoute, onRecentWalletsChanged })

    // Report active state up so the Home tab's single-writer effect hides the
    // bottom tab bar while any withdraw surface is open.
    useEffect(() => {
      onActiveChange?.(integration.active)
    }, [integration.active, onActiveChange])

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
      onchainWithdrawVisible,
      onchainStartMode,
      prefillAddress,
      prefillAlias,
      prefillProvenance,
      handleOnchainWithdrawBack,
      handleOnchainWithdrawSubmit,
      handleEditWallet,
      handleDeleteWallet,
      handleConnectWallet,
      walletPickerVisible,
      walletPickerItems,
      handleWalletPickerTap,
      handleWalletPickerBack,
      withdrawFundsVisible,
      txStatus,
      handleWithdrawBack,
      handleWithdrawAmountEntered,
      handleWithdrawConfirm,
      handleWithdrawDone,
      handleWithdrawRetry,
    } = integration

    const resolvedBalanceDisplay = balanceDisplay ?? `${balance.toFixed(2)} ${WALLET_TOKEN_SYMBOL}`
    const recentWalletsJson = JSON.stringify(recentWallets)

    return (
      <>
        <NativeOnchainWithdrawView
          style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
          pointerEvents={onchainWithdrawVisible ? "auto" : "none"}
          visible={onchainWithdrawVisible}
          startMode={onchainStartMode}
          recentWallets={recentWalletsJson}
          balance={resolvedBalanceDisplay}
          balanceRaw={balance}
          tokenSymbol={WALLET_TOKEN_SYMBOL}
          etaText={etaText}
          prefillAddress={prefillAddress}
          prefillAlias={prefillAlias}
          prefillProvenance={prefillProvenance}
          onBack={handleOnchainWithdrawBack}
          onSubmit={handleOnchainWithdrawSubmit}
          onEditWallet={handleEditWallet}
          onDeleteWallet={handleDeleteWallet}
          onConnectWallet={handleConnectWallet}
        />

        <NativeReceiveWalletPickerView
          style={[StyleSheet.absoluteFill, { zIndex: 2 }]}
          pointerEvents={walletPickerVisible ? "auto" : "none"}
          visible={walletPickerVisible}
          wallets={walletPickerItems}
          onWalletTap={handleWalletPickerTap}
          onBack={handleWalletPickerBack}
        />

        <NativeWithdrawFundsView
          style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
          pointerEvents={withdrawFundsVisible ? "auto" : "none"}
          visible={withdrawFundsVisible}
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
          l1TxHash={withdrawFlow.l1TxHash}
          signing={withdrawFlow.signing}
          txStatus={txStatus}
          statusRemaining={txStatus === "pending" ? etaText : ""}
          currentUserName={currentUserName}
          currentUserHandle={currentUserHandle}
          onBack={handleWithdrawBack}
          onAmountEntered={handleWithdrawAmountEntered}
          onConfirmTap={handleWithdrawConfirm}
          onDone={handleWithdrawDone}
          onRetry={handleWithdrawRetry}
          onRequestLocalCancel={withdrawFlow.cancel}
        />
      </>
    )
  },
)

WithdrawFlowNative.displayName = "WithdrawFlowNative"
