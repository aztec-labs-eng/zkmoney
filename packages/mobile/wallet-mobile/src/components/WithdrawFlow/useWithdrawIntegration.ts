/**
 * Internal hook for <WithdrawFlowNative />. Owns every piece of state,
 * effect, and handler needed to drive the underlying Expo views:
 *   - NativeOnchainWithdrawView  — recipient picker (frame 02) + address form
 *                                  (03/04)
 *   - NativeReceiveWalletPickerView — reused for the "Connect your mobile
 *                                  wallet" picker (frame 05); on the send side
 *                                  tapping a wallet just routes to the manual
 *                                  address form (live WalletConnect deferred)
 *   - NativeWithdrawFundsView    — amount (08/09) → confirm (10) → sending
 *                                  (11, 40s cancel countdown) → detail (12/13)
 *                                  / failed
 *
 * Kept private to the WithdrawFlow folder — the parent app surface only
 * sees the imperative handle exposed via ref + the rendered component.
 */

import { useCallback, useEffect, useMemo, useState } from "react"
import { Alert, Linking } from "react-native"
import { isAddress, getAddress } from "viem"

import { asyncStorageAdapter } from "../../platform/adapters"
import { upsertSavedL1WalletContact } from "../../platform/bridge/l1WalletContacts"
import { WithdrawalStorage, WithdrawalTrackingService } from "@obsidion/front-core"
import { RELAYER_URL, RELAYER_HEADERS } from "../../config"
import { useWithdrawFlow, type UseWithdrawFlowResult } from "../../hooks/useWithdrawFlow"
import { l1ExplorerTxUrl } from "../../utils/explorer"
import { WALLETS } from "../../wallet/wallets"
import { COINBASE_WALLET_ID } from "../../utils/deposit/depositFlowHelpers"
import type { WalletItemData } from "../../../modules/native-ui"

// Mirror useReceiveFromEth's picker list shape (these two are local consts
// there, not exported). Trust Wallet is dropped; a synthetic "Wallet Connect"
// row is appended.
const TRUST_WALLET_ID = "4622a2b2d6af1c9844944291e5e7351a6aa24cd7b23099efac1b2fd875da31a0"
const WALLETCONNECT_ROW_ID = "walletconnect"

/** Sent-transfer detail status (Figma 7585-9703 pending / 7585-9891 completed). */
export type WithdrawTxStatus = "pending" | "completed" | "failed"

export interface UseWithdrawIntegrationOptions {
  /** Current L2 balance in token units (USDC). Passed through to the amount screen. */
  balance: number
}

export interface UseWithdrawIntegrationResult {
  // Imperative API (the ref surface).
  openForLinkedWallet: (params: { address: string; alias?: string }) => void
  openSendToL1: () => void
  retry: (handle: string) => void
  openExplorer: (hash: string) => void

  /** Any withdraw surface is open — the Home tab uses this to hide the tab bar. */
  active: boolean

  // OnchainWithdraw (picker + form) props.
  onchainWithdrawVisible: boolean
  onchainStartMode: "recent" | "form"
  prefillAddress: string
  prefillAlias: string
  prefillProvenance: "deposit-attested" | "saved-recipient"
  handleOnchainWithdrawBack: () => void
  handleOnchainWithdrawSubmit: (event: {
    nativeEvent: {
      address: string
      alias: string
      provenance: "deposit-attested" | "saved-recipient"
    }
  }) => void
  handleConnectWallet: () => void

  // Wallet picker (frame 05, reused ReceiveWalletPicker) props.
  walletPickerVisible: boolean
  walletPickerItems: WalletItemData[]
  handleWalletPickerTap: (event: { nativeEvent: { id: string } }) => void
  handleWalletPickerBack: () => void

  // WithdrawFunds screen props (view spread).
  withdrawFundsVisible: boolean
  withdrawFlow: UseWithdrawFlowResult
  txStatus: WithdrawTxStatus
  handleWithdrawBack: () => void
  handleWithdrawAmountEntered: (event: { nativeEvent: { amount: string } }) => void
  handleWithdrawConfirm: () => void
  handleWithdrawDone: () => void
  handleWithdrawRetry: () => void
}

export function useWithdrawIntegration(
  options: UseWithdrawIntegrationOptions,
): UseWithdrawIntegrationResult {
  const withdrawFlow = useWithdrawFlow()

  const [onchainWithdrawVisible, setOnchainWithdrawVisibleRaw] = useState(false)
  const [walletPickerVisible, setWalletPickerVisibleRaw] = useState(false)
  const [withdrawFundsVisible, setWithdrawFundsVisibleRaw] = useState(false)

  // Landing mode for the OnchainWithdraw screen: "recent" (the picker, default
  // for the "To an Ethereum address" entry) or "form" (chat-bubble entry with
  // a prefilled address, or the connect-mobile-wallet entry with a prefilled
  // wallet name).
  const [onchainStartMode, setOnchainStartMode] = useState<"recent" | "form">("recent")

  // Prefill applied when OnchainWithdraw lands in `.form`.
  const [prefillAddress, setPrefillAddress] = useState("")
  const [prefillAlias, setPrefillAlias] = useState("")
  const [prefillProvenance, setPrefillProvenance] = useState<
    "deposit-attested" | "saved-recipient"
  >("deposit-attested")

  // Live sent-transfer detail status, fed from WithdrawalStorage (frames 12/13).
  const [txStatus, setTxStatus] = useState<WithdrawTxStatus>("pending")

  const clearPrefill = useCallback(() => {
    setPrefillAddress("")
    setPrefillAlias("")
    setPrefillProvenance("deposit-attested")
  }, [])

  // The bottom tab bar is owned by the Home tab's single-writer effect
  // (app/(tabs)/index.tsx), which hides it whenever any home-tab overlay —
  // including this withdraw flow — is active. WithdrawFlowNative reports its
  // `active` state up via `onActiveChange`; these wrappers just track
  // visibility (no direct setTabBarHidden — a second writer would race the
  // home effect, leaving the bar visible over the withdraw screens).
  const setWithdrawFundsVisible = setWithdrawFundsVisibleRaw
  const setOnchainWithdrawVisible = setOnchainWithdrawVisibleRaw
  const setWalletPickerVisible = setWalletPickerVisibleRaw

  // Any withdraw surface open → the Home tab hides the bar (see onActiveChange).
  const active = onchainWithdrawVisible || walletPickerVisible || withdrawFundsVisible

  // ── Wallet picker list (frame 05) — mirrors useReceiveFromEth.walletsForUI ──

  const walletPickerItems = useMemo<WalletItemData[]>(() => {
    const named: WalletItemData[] = WALLETS.filter((w) => w.id !== TRUST_WALLET_ID).map((w) => ({
      id: w.id,
      name: w.name,
      imageUrl: w.image_url,
      isConnected: false,
      isRecent: false,
      // Coinbase's WalletConnect-CDN logo is a solid-blue placeholder — render
      // the bundled Figma Coinbase mark instead.
      ...(w.id === COINBASE_WALLET_ID ? { logoName: "wallet-coinbase" } : {}),
    }))
    return [
      ...named,
      {
        id: WALLETCONNECT_ROW_ID,
        name: "Wallet Connect",
        isConnected: false,
        isRecent: false,
        logoName: "wallet-walletconnect",
      },
    ]
  }, [])

  const walletNameForId = useCallback((id: string): string => {
    if (id === WALLETCONNECT_ROW_ID) return ""
    return WALLETS.find((w) => w.id === id)?.name ?? ""
  }, [])

  // ── Detail status subscription (frames 12/13) ────────────────────────────
  // While on the in-flow detail step, mirror the active WithdrawalRecord's
  // phase onto txStatus (pending → completed/failed). The detached mining wait
  // + WithdrawalTrackingService drive the phase forward; onListChanged fires on
  // each transition. statusRemaining is a best-effort ETA fed from etaText at
  // the view layer (no authoritative remaining-time source — see DESIGN §3.4).
  useEffect(() => {
    if (withdrawFlow.step !== "detail" || !withdrawFlow.activeKey) {
      setTxStatus("pending")
      return
    }
    const key = withdrawFlow.activeKey
    const store = WithdrawalStorage.get(asyncStorageAdapter)
    const apply = () => {
      const rec = store.get(key)
      if (!rec) return
      if (rec.phase === "done") setTxStatus("completed")
      else if (rec.phase === "failed") setTxStatus("failed")
      else setTxStatus("pending")
    }
    apply()
    return store.onListChanged(apply)
  }, [withdrawFlow.step, withdrawFlow.activeKey])

  // ── Imperative entry points ──────────────────────────────────────────────

  const openForLinkedWallet = useCallback(
    ({ address, alias }: { address: string; alias?: string }) => {
      if (!isAddress(address)) {
        Alert.alert("Invalid recipient", "This linked wallet has no valid L1 address.")
        return
      }
      withdrawFlow.reset()
      setWalletPickerVisible(false)
      setWithdrawFundsVisible(false)
      // Set the form-landing props (startMode + prefill) in this commit, then
      // flip `visible` on the next frame so they reach the native VM first.
      // OnchainWithdraw's `.onChange(visible)` reads prefillAddress/prefillAlias
      // to apply the form prefill; flipping `visible` in the same commit risks
      // the Expo prop-ordering race (each Prop dispatches its own
      // main-queue async with no inter-prop ordering guarantee). Mirrors the
      // deferral in `handleWalletPickerTap`.
      setOnchainStartMode("form")
      setPrefillAddress(getAddress(address))
      setPrefillAlias(alias ?? "")
      setPrefillProvenance("deposit-attested")
      requestAnimationFrame(() => setOnchainWithdrawVisible(true))
    },
    [setOnchainWithdrawVisible, setWalletPickerVisible, setWithdrawFundsVisible, withdrawFlow],
  )

  const openSendToL1 = useCallback(() => {
    setWalletPickerVisible(false)
    setWithdrawFundsVisible(false)
    withdrawFlow.reset()
    clearPrefill()
    setOnchainStartMode("recent")
    setOnchainWithdrawVisible(true)
  }, [
    clearPrefill,
    setOnchainWithdrawVisible,
    setWalletPickerVisible,
    setWithdrawFundsVisible,
    withdrawFlow,
  ])

  const retry = useCallback(async (handle: string) => {
    try {
      const store = WithdrawalStorage.get(asyncStorageAdapter)
      const tracker = WithdrawalTrackingService.get({
        store,
        relayerUrl: RELAYER_URL,
        relayerHeaders: RELAYER_HEADERS,
      })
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

  // ── OnchainWithdraw (picker + form) handlers ─────────────────────────────

  const handleOnchainWithdrawBack = useCallback(() => {
    setOnchainWithdrawVisible(false)
    withdrawFlow.reset()
    clearPrefill()
    setOnchainStartMode("recent")
  }, [clearPrefill, setOnchainWithdrawVisible, withdrawFlow])

  const handleOnchainWithdrawSubmit = useCallback(
    (event: {
      nativeEvent: {
        address: string
        alias: string
        provenance: "deposit-attested" | "saved-recipient"
      }
    }) => {
      const raw = event.nativeEvent.address.trim()
      if (!isAddress(raw)) {
        Alert.alert("Invalid address", "Enter a valid L1 address to continue.")
        return
      }
      const checksummed = getAddress(raw)
      const alias = event.nativeEvent.alias.trim()
      withdrawFlow.initiate({
        recipient: checksummed,
        recipientAlias: alias || undefined,
        recipientProvenance: event.nativeEvent.provenance,
        tokenSymbol: "USDC",
      })
      // Persist the named recipient so it appears under "Recent" next time
      // (the recentWithdrawWallets memo reads these l1WalletContacts). Only
      // when the user actually named it.
      if (alias) {
        void upsertSavedL1WalletContact({ address: checksummed, name: alias })
      }
      // No amount here — WithdrawFunds lands on its `amount` step (initiate set
      // step = "amount"). Keep OnchainWithdraw MOUNTED + visible underneath the
      // (opaque, AuroraBackground) amount screen rather than hiding it: backing
      // out of `amount` then merely hides WithdrawFunds and uncovers the
      // recipient screen already sitting at rest (contentOffset 0), instead of
      // sliding it back in from the right over the Send landing
      // (`ModalContainerView` animates in on every false→true). The picker is
      // hidden only when advancing PAST amount to `confirm` (see
      // `handleWithdrawAmountEntered`) — invisibly, under the opaque amount
      // overlay — so completing the withdraw reveals the Send landing, not the
      // picker. The prefill is likewise NOT cleared here, so the recipient form
      // keeps its address across the back round-trip; it is reset on the next
      // fresh entry (`openSendToL1` / `openForLinkedWallet`) or a full back-out
      // (`handleOnchainWithdrawBack`).
      setWithdrawFundsVisible(true)
    },
    [setWithdrawFundsVisible, withdrawFlow],
  )

  const handleConnectWallet = useCallback(() => {
    // Open the reused wallet picker over the OnchainWithdraw screen (which
    // stays mounted in `.recent` underneath).
    setWalletPickerVisible(true)
  }, [setWalletPickerVisible])

  const handleWalletPickerTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      // Live WalletConnect is deferred — tapping a wallet routes to the manual
      // address form with the wallet's name pre-filled (the user pastes the
      // address). OnchainWithdraw stays mounted underneath; flip its startMode
      // recent → form on the next frame so the prefillAlias prop lands first
      // (avoids a startMode/alias prop-ordering race across the bridge).
      const name = walletNameForId(event.nativeEvent.id)
      setPrefillAddress("")
      setPrefillAlias(name)
      setPrefillProvenance("saved-recipient")
      setWalletPickerVisible(false)
      requestAnimationFrame(() => setOnchainStartMode("form"))
    },
    [walletNameForId, setWalletPickerVisible],
  )

  const handleWalletPickerBack = useCallback(() => {
    // Dismiss the picker; OnchainWithdraw remains visible underneath in `.recent`.
    setWalletPickerVisible(false)
  }, [setWalletPickerVisible])

  // ── WithdrawFunds screen handlers ────────────────────────────────────────

  const handleWithdrawBack = useCallback(() => {
    if (withdrawFlow.step === "sending") {
      // Cancel CTA (40s countdown) → abort the in-flight prove off-chain.
      withdrawFlow.cancel()
      return
    }
    if (withdrawFlow.step === "confirm") {
      // Confirm-sheet back chevron → return to the amount step. Re-show the
      // recipient screen underneath (invisibly, under the still-opaque amount
      // overlay) so a subsequent back from `amount` uncovers it in place rather
      // than sliding it in (it was hidden when we advanced past `amount`).
      setOnchainWithdrawVisible(true)
      withdrawFlow.goToAmount()
      return
    }
    // Amount step back → uncover the recipient screen already mounted at rest
    // underneath (kept visible since the forward transition — see
    // `handleOnchainWithdrawSubmit`). Hiding WithdrawFunds reveals it in place,
    // with no slide-in from the right and no flash of the Send landing behind
    // it; `setOnchainWithdrawVisible(true)` is a defensive no-op (already
    // visible). `reset()` clears the entered amount; the recipient screen keeps
    // its last surface (recent picker, or the typed / prefilled form) via its
    // own SwiftUI @State. `active` stays true throughout.
    setWithdrawFundsVisible(false)
    setOnchainWithdrawVisible(true)
    withdrawFlow.reset()
  }, [setOnchainWithdrawVisible, setWithdrawFundsVisible, withdrawFlow])

  const handleWithdrawAmountEntered = useCallback(
    (event: { nativeEvent: { amount: string } }) => {
      // Advancing past the amount step → hide the recipient screen now, while
      // it's still covered by the opaque WithdrawFunds overlay so its slide-out
      // is invisible. This is what lets a later "Done" from the detail step
      // reveal the Send landing rather than the picker. It is re-shown (also
      // invisibly) if the user backs from `confirm` to `amount`
      // (see `handleWithdrawBack`).
      setOnchainWithdrawVisible(false)
      withdrawFlow.goToConfirm(event.nativeEvent.amount)
    },
    [setOnchainWithdrawVisible, withdrawFlow],
  )

  const handleWithdrawConfirm = useCallback(() => {
    // Kick off the burn pipeline; submit() flips to `sending` (the cancel CTA
    // with its SwiftUI-local 40s countdown) and hands off to `detail` only once
    // the L2 burn is actually submitted.
    withdrawFlow.startWithdraw()
  }, [withdrawFlow])

  const handleWithdrawDone = useCallback(() => {
    // Close the whole flow → hide both surfaces and reveal the Send landing.
    // The recipient screen was already hidden when we advanced past `amount`
    // (`handleWithdrawAmountEntered`), so hiding it here is a defensive no-op;
    // the key is that it is NOT visible at this point, so dismissing
    // WithdrawFunds doesn't briefly uncover the picker.
    setOnchainWithdrawVisible(false)
    setWithdrawFundsVisible(false)
    withdrawFlow.reset()
  }, [setOnchainWithdrawVisible, setWithdrawFundsVisible, withdrawFlow])

  const handleWithdrawRetry = useCallback(() => {
    void withdrawFlow.retry()
  }, [withdrawFlow])

  return {
    openForLinkedWallet,
    openSendToL1,
    retry,
    openExplorer,

    active,

    onchainWithdrawVisible,
    onchainStartMode,
    prefillAddress,
    prefillAlias,
    prefillProvenance,
    handleOnchainWithdrawBack,
    handleOnchainWithdrawSubmit,
    handleConnectWallet,

    walletPickerVisible,
    walletPickerItems,
    handleWalletPickerTap,
    handleWalletPickerBack,

    withdrawFundsVisible,
    withdrawFlow,
    txStatus,
    handleWithdrawBack,
    handleWithdrawAmountEntered,
    handleWithdrawConfirm,
    handleWithdrawDone,
    handleWithdrawRetry,
  }
}
