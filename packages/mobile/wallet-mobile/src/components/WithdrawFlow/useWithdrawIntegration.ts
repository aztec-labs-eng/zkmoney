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

import { asyncStorageAdapter } from "../../platform/adapters"
import { WithdrawalStorage, WithdrawalTrackingService } from "@obsidion/front-core"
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
  openSendToL1: () => void
  retry: (handle: string) => void
  openExplorer: (hash: string) => void

  // Address-entry sheet props.
  onchainWithdrawVisible: boolean
  addressSheetVisible: boolean
  addressSheetTitle: string
  addressSheetSubtitle: string
  handleAddressSheetDismiss: () => void
  handleAddressSheetSubmit: (event: { nativeEvent: { address: string; alias: string } }) => void
  handleOnchainWithdrawBack: () => void
  handleOnchainWithdrawSubmit: (event: {
    nativeEvent: {
      address: string
      alias: string
      amount: string
      provenance: "deposit-attested" | "saved-recipient"
    }
  }) => void

  // OnchainWithdraw prefill — non-empty address makes the screen land in
  // `.form` mode with the recipient pre-populated. Driven by the chat-bubble
  // Withdraw entry path (`openForLinkedWallet`); cleared when the screen
  // closes so subsequent `openSendToL1` entries land in `.recent`.
  prefillAddress: string
  prefillAlias: string
  prefillProvenance: "deposit-attested" | "saved-recipient"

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
  const [onchainWithdrawVisible, setOnchainWithdrawVisibleRaw] = useState(false)
  const [addressSheetTitle] = useState("Withdraw to L1")
  const [addressSheetSubtitle] = useState("")
  const [withdrawFundsVisible, setWithdrawFundsVisibleRaw] = useState(false)

  // Prefill state for the OnchainWithdraw screen. Set by `openForLinkedWallet`
  // so the screen lands in `.form` mode with the linked wallet's address
  // already populated; cleared on every exit (back/submit) so `openSendToL1`
  // continues to land in `.recent`.
  const [prefillAddress, setPrefillAddress] = useState("")
  const [prefillAlias, setPrefillAlias] = useState("")
  const [prefillProvenance, setPrefillProvenance] = useState<
    "deposit-attested" | "saved-recipient"
  >("deposit-attested")

  const clearPrefill = useCallback(() => {
    setPrefillAddress("")
    setPrefillAlias("")
    setPrefillProvenance("deposit-attested")
  }, [])

  // Hide the tab bar whenever the full-screen withdraw flow is up. Mirrors
  // the pattern the parent uses for its other modal views.
  const setWithdrawFundsVisible = useCallback(
    (visible: boolean) => {
      setWithdrawFundsVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  const setOnchainWithdrawVisible = useCallback(
    (visible: boolean) => {
      setOnchainWithdrawVisibleRaw(visible)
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
      // Reset any in-flight withdraw state first so the OnchainWithdraw form
      // starts clean. The actual `withdrawFlow.initiate(...)` call happens on
      // submit (inside `handleOnchainWithdrawSubmit`) once the user enters an
      // amount — the linked wallet's address travels via prefill props, not
      // via withdrawFlow state. This keeps the OnchainWithdraw form path
      // identical for chat-bubble vs `openSendToL1` entries.
      withdrawFlow.reset()
      setPrefillAddress(getAddress(address))
      setPrefillAlias(alias ?? "")
      setPrefillProvenance("deposit-attested")
      setAddressSheetVisible(false)
      setWithdrawFundsVisible(false)
      setOnchainWithdrawVisible(true)
    },
    [setOnchainWithdrawVisible, setWithdrawFundsVisible, withdrawFlow],
  )

  const openSendToL1 = useCallback(() => {
    setAddressSheetVisible(false)
    setWithdrawFundsVisible(false)
    withdrawFlow.reset()
    clearPrefill()
    setOnchainWithdrawVisible(true)
  }, [clearPrefill, setOnchainWithdrawVisible, setWithdrawFundsVisible, withdrawFlow])

  const retry = useCallback(async (handle: string) => {
    try {
      const store = WithdrawalStorage.get(asyncStorageAdapter)
      // Boot-wired singleton (app/_layout). Post-mine "check again" re-polls
      // chain; a re-burn would double-spend, so it lives in the hook, not here.
      const tracker = WithdrawalTrackingService.get()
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
        err instanceof Error ? err.message : "Could not re-check the withdrawal.",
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

  const handleOnchainWithdrawBack = useCallback(() => {
    setOnchainWithdrawVisible(false)
    withdrawFlow.reset()
    clearPrefill()
  }, [clearPrefill, setOnchainWithdrawVisible, withdrawFlow])

  const handleOnchainWithdrawSubmit = useCallback(
    (event: {
      nativeEvent: {
        address: string
        alias: string
        amount: string
        provenance: "deposit-attested" | "saved-recipient"
      }
    }) => {
      const raw = event.nativeEvent.address.trim()
      if (!isAddress(raw)) {
        Alert.alert("Invalid address", "Enter a valid L1 address to continue.")
        return
      }
      const amount = event.nativeEvent.amount.trim()
      const parsed = Number(amount)
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed > options.balance) {
        Alert.alert("Invalid amount", "Enter an amount within your available balance.")
        return
      }
      const alias = event.nativeEvent.alias.trim()
      withdrawFlow.initiate({
        recipient: getAddress(raw),
        recipientAlias: alias || undefined,
        recipientProvenance: event.nativeEvent.provenance,
        tokenSymbol: "USDC",
      })
      withdrawFlow.goToConfirm(amount)
      setOnchainWithdrawVisible(false)
      setWithdrawFundsVisible(true)
      clearPrefill()
    },
    [
      clearPrefill,
      options.balance,
      setOnchainWithdrawVisible,
      setWithdrawFundsVisible,
      withdrawFlow,
    ],
  )

  // ── WithdrawFunds screen handlers ────────────────────────────────────────

  // when the user taps Back during `sending`, route
  // to `withdrawFlow.cancel()` (abort, not park). The hook calls
  // `wallet.requestLocalCancel`; on `aborted-local`, it writes CANCELLED
  // via the cross-store router and transitions through `cleaning-up`
  // back to the confirm step. For non-sending steps (`amount`,
  // `confirm`, `success`, `failed`), the legacy dismiss + reset
  // semantics apply.
  const handleWithdrawBack = useCallback(() => {
    if (withdrawFlow.step === "sending") {
      withdrawFlow.cancel()
      return
    }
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

  useEffect(() => {
    if (withdrawFlow.step !== "success") return
    handleWithdrawDone()
  }, [handleWithdrawDone, withdrawFlow.step])

  const handleWithdrawRetry = useCallback(() => {
    void withdrawFlow.retry()
  }, [withdrawFlow])

  return {
    openForLinkedWallet,
    openSendToL1,
    retry,
    openExplorer,

    onchainWithdrawVisible,
    addressSheetVisible,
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
    withdrawFlow,
    handleWithdrawBack,
    handleWithdrawAmountEntered,
    handleWithdrawConfirm,
    handleWithdrawDone,
    handleWithdrawRetry,
  }
}
