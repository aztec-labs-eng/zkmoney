/**
 * Internal hook for <WithdrawFlowNative />. Owns every piece of state,
 * effect, and handler needed to drive the two underlying Expo views
 * (NativeAddressEntrySheetView + NativeWithdrawFundsView).
 *
 * Kept private to the WithdrawFlow folder — the parent app surface only
 * sees the imperative handle exposed via ref + the rendered component.
 */

import { useCallback, useEffect, useState } from "react"
import { Alert, Linking } from "react-native"
import { isAddress, getAddress } from "viem"

import { asyncStorageAdapter } from "../../backend/adapters"
import {
  WithdrawalStore,
  WithdrawalTrackingService,
} from "../../backend/bridge"
import { useBottomSheet } from "../../contexts/BottomSheetContext"
import {
  useWithdrawFlow,
  type WithdrawFlowHandle as WithdrawFlowHookHandle,
} from "../../hooks/useWithdrawFlow"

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
  handleAddressSheetSubmit: (event: {
    nativeEvent: { address: string; alias: string }
  }) => void

  // Withdraw funds screen props (view spread).
  withdrawFundsVisible: boolean
  withdrawFlow: WithdrawFlowHookHandle
  handleWithdrawBack: () => void
  handleWithdrawAmountEntered: (event: { nativeEvent: { amount: string } }) => void
  handleWithdrawConfirm: () => void
  handleWithdrawDone: () => void
  handleWithdrawRetry: () => void
}

/**
 * Resolve the block-explorer URL for an L1 tx hash. Hardcoded to Etherscan
 * mainnet — per-chain routing is a deferred-to-implementation item in the
 * plan. When NETWORK-conditional routing lands, swap this for a helper
 * driven off the `Network` enum.
 */
function explorerUrl(hash: string): string {
  return `https://etherscan.io/tx/${hash}`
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

  // Warm up the WithdrawalStore + tracker and resume any in-flight withdrawals
  // left over from a previous app session. Mirrors the DepositTrackingService
  // resume pattern, minus the expired-revival step (withdraws have no TTL —
  // once burned, the relayer will finalize eventually).
  useEffect(() => {
    const store = WithdrawalStore.get(asyncStorageAdapter)
    const tracker = WithdrawalTrackingService.get(store)
    void tracker.resumeAll().catch((err) => {
      console.warn("[WithdrawalTracking] resumeAll failed:", err)
    })
  }, [])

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
      const store = WithdrawalStore.get(asyncStorageAdapter)
      const tracker = WithdrawalTrackingService.get(store)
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
    void Linking.openURL(explorerUrl(hash)).catch((err) => {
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
