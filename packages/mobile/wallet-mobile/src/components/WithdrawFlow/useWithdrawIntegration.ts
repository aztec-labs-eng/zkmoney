/**
 * Internal hook for <WithdrawFlowNative />. Owns every piece of state,
 * effect, and handler needed to drive the two underlying Expo views
 * (NativeAddressEntrySheetView + NativeWithdrawFundsView).
 *
 * Kept private to the WithdrawFlow folder — the parent app surface only
 * sees the imperative handle exposed via ref + the rendered component.
 */

import { useCallback, useState } from "react"
import { Alert, Linking } from "react-native"
import { isAddress, getAddress } from "viem"

import { asyncStorageAdapter } from "../../platform/adapters"
import { WithdrawalStorage, WithdrawalTrackingService } from "@obsidion/front-core"
import { RELAYER_URL } from "../../config"
import { useBottomSheet } from "../../contexts/BottomSheetContext"
import { useWithdrawFlow, type UseWithdrawFlowResult } from "../../hooks/useWithdrawFlow"
import { l1ExplorerTxUrl } from "../../utils/explorer"

export interface UseWithdrawIntegrationOptions {
  /** Current L2 balance in token units (USDC). Passed through to the amount screen. */
  balance: number
}

/**
 * Return shape — split into three conceptual groups:
 *   - `imperative` methods exposed to the parent via ref
 *   - `flow` state + view-facing handlers for rendering the two Expo views
 *   - `sheet` / view visibility booleans + title/subtitle copy for the address sheet
 */
export interface UseWithdrawIntegrationResult {
  // Imperative API (the ref surface).
  openForLinkedWallet: (params: { address: string; alias?: string }) => void
  openToNewAddress: () => void
  openSendToL1: () => void
  retry: (handle: string) => void
  openExplorer: (hash: string) => void

  // Address-entry sheet props.
  addressSheetVisible: boolean
  addressSheetTitle: string
  addressSheetSubtitle: string
  handleAddressSheetDismiss: () => void
  handleAddressSheetSubmit: (event: { nativeEvent: { address: string; alias: string } }) => void

  // Withdraw funds screen props (view spread).
  withdrawFundsVisible: boolean
  withdrawFlow: UseWithdrawFlowResult
  handleWithdrawBack: () => void
  handleWithdrawAmountEntered: (event: { nativeEvent: { amount: string } }) => void
  handleWithdrawConfirm: () => void
  handleWithdrawDone: () => void
  handleWithdrawRetry: () => void
}

export function useWithdrawIntegration(
  options: UseWithdrawIntegrationOptions,
): UseWithdrawIntegrationResult {
  const { setTabBarHidden } = useBottomSheet()
  const withdrawFlow = useWithdrawFlow()

  const [addressSheetVisible, setAddressSheetVisible] = useState(false)
  const [addressSheetTitle, setAddressSheetTitle] = useState("Withdraw to L1")
  const [addressSheetSubtitle, setAddressSheetSubtitle] = useState("")
  const [withdrawFundsVisible, setWithdrawFundsVisibleRaw] = useState(false)

  // Hide the tab bar whenever the full-screen withdraw flow is up. Mirrors
  // the pattern the parent uses for its other modal views.
  const setWithdrawFundsVisible = useCallback(
    (visible: boolean) => {
      setWithdrawFundsVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  // Bridge bootstrap + resume happens in app/_layout.tsx post-PXE-init so a
  // cold launch straight to the Activity tab still picks up stalled work
  // (this component mounts only inside HomeWithAccount). No hook-level
  // resume is needed here any longer.

  // ── Imperative entry points ──────────────────────────────────────────────

  const openForLinkedWallet = useCallback(
    ({ address, alias }: { address: string; alias?: string }) => {
      if (!isAddress(address)) {
        Alert.alert("Invalid recipient", "This linked wallet has no valid L1 address.")
        return
      }
      withdrawFlow.initiate({
        recipient: getAddress(address),
        recipientAlias: alias,
        recipientProvenance: "deposit-attested",
        tokenSymbol: "USDC",
      })
      setAddressSheetVisible(false)
      setWithdrawFundsVisible(true)
    },
    [withdrawFlow, setWithdrawFundsVisible],
  )

  const openToNewAddress = useCallback(() => {
    setAddressSheetTitle("Withdraw to a different L1 address")
    setAddressSheetSubtitle("")
    setAddressSheetVisible(true)
  }, [])

  const openSendToL1 = useCallback(() => {
    setAddressSheetTitle("Send to L1 address")
    setAddressSheetSubtitle("Withdraw to an Ethereum address")
    setAddressSheetVisible(true)
  }, [])

  const retry = useCallback(async (handle: string) => {
    try {
      const store = WithdrawalStorage.get(asyncStorageAdapter)
      const tracker = WithdrawalTrackingService.get({ store, relayerUrl: RELAYER_URL })
      const record = store.get(handle)
      if (!record?.l2TxHash) {
        Alert.alert("Can't retry yet", "This withdrawal hasn't been mined on L2 yet.")
        return
      }
      await tracker.retry(record.l2TxHash)
    } catch (err) {
      console.warn("[Withdraw] retry failed:", err)
      Alert.alert(
        "Retry failed",
        err instanceof Error ? err.message : "Could not reach the relayer.",
      )
    }
  }, [])

  const openExplorer = useCallback((hash: string) => {
    void Linking.openURL(l1ExplorerTxUrl(hash)).catch((err) => {
      console.warn("[Withdraw] open explorer failed:", err)
    })
  }, [])

  // ── Address-entry sheet handlers ─────────────────────────────────────────

  const handleAddressSheetDismiss = useCallback(() => {
    setAddressSheetVisible(false)
  }, [])

  const handleAddressSheetSubmit = useCallback(
    (event: { nativeEvent: { address: string; alias: string } }) => {
      const raw = event.nativeEvent.address.trim()
      if (!isAddress(raw)) {
        Alert.alert("Invalid address", "Enter a valid L1 address to continue.")
        return
      }
      const alias = event.nativeEvent.alias.trim()
      withdrawFlow.initiate({
        recipient: getAddress(raw),
        recipientAlias: alias || undefined,
        recipientProvenance: "saved-recipient",
        tokenSymbol: "USDC",
      })
      setAddressSheetVisible(false)
      setWithdrawFundsVisible(true)
    },
    [withdrawFlow, setWithdrawFundsVisible],
  )

  // ── WithdrawFunds screen handlers ────────────────────────────────────────

  const handleWithdrawBack = useCallback(() => {
    setWithdrawFundsVisible(false)
    withdrawFlow.reset()
  }, [setWithdrawFundsVisible, withdrawFlow])

  const handleWithdrawAmountEntered = useCallback(
    (event: { nativeEvent: { amount: string } }) => {
      withdrawFlow.goToConfirm(event.nativeEvent.amount)
    },
    [withdrawFlow],
  )

  const handleWithdrawConfirm = useCallback(() => {
    void withdrawFlow.submit()
  }, [withdrawFlow])

  const handleWithdrawDone = useCallback(() => {
    setWithdrawFundsVisible(false)
    withdrawFlow.reset()
  }, [setWithdrawFundsVisible, withdrawFlow])

  const handleWithdrawRetry = useCallback(() => {
    void withdrawFlow.retry()
  }, [withdrawFlow])

  return {
    openForLinkedWallet,
    openToNewAddress,
    openSendToL1,
    retry,
    openExplorer,

    addressSheetVisible,
    addressSheetTitle,
    addressSheetSubtitle,
    handleAddressSheetDismiss,
    handleAddressSheetSubmit,

    withdrawFundsVisible,
    withdrawFlow,
    handleWithdrawBack,
    handleWithdrawAmountEntered,
    handleWithdrawConfirm,
    handleWithdrawDone,
    handleWithdrawRetry,
  }
}
