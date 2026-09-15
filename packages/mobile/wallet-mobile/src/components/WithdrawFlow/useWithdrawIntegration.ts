/**
 * Internal hook for <WithdrawFlowNative />. Owns every piece of state,
 * effect, and handler needed to drive the underlying Expo views:
 *   - NativeOnchainWithdrawView  — recipient picker + address form
 *   - NativeReceiveWalletPickerView — reused for the "Connect your mobile
 *                                  wallet" picker; tapping a wallet
 *                                  runs the live Reown/WalletConnect connect
 *                                  (same context as the deposit flow) and lands
 *                                  the address form with the connected account
 *                                  as the recipient
 *   - NativeWithdrawFundsView    — amount → confirm → sending (40s cancel countdown)
 *                                → detail / failed
 *
 * Kept private to the WithdrawFlow folder — the parent app surface only
 * sees the imperative handle exposed via ref + the rendered component.
 */

import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Alert, Linking } from "react-native"
import { useRouter } from "expo-router"
import { isAddress, getAddress } from "viem"

import { asyncStorageAdapter } from "../../platform/adapters"
import {
  deleteSavedL1WalletContact,
  updateSavedL1WalletContact,
  upsertSavedL1WalletContact,
} from "../../platform/bridge/l1WalletContacts"
import { WithdrawalStorage, WithdrawalTrackingService } from "@obsidion/front-core"
import { useWithdrawFlow, type UseWithdrawFlowResult } from "../../hooks/useWithdrawFlow"
import { useWalletConnect } from "../../contexts/WalletConnectContext"
import {
  markWithdrawReturnPending,
  clearWithdrawReturnPending,
} from "../../wallet/pendingWithdrawReturn"
import { clearReceiveEthReturnPending } from "../../wallet/pendingReceiveEthReturn"
import { l1ExplorerTxUrl } from "../../utils/explorer"
import { WALLETS, COINBASE_WALLET_ID } from "../../wallet/wallets"
import type { WalletItemData } from "../../../modules/native-ui"
import { logger } from "@/utils/logger"

// Mirror useReceiveFromEth's picker list shape (these two are local consts
// there, not exported). Trust Wallet is dropped; a synthetic "Wallet Connect"
// row is appended.
const TRUST_WALLET_ID = "4622a2b2d6af1c9844944291e5e7351a6aa24cd7b23099efac1b2fd875da31a0"
const WALLETCONNECT_ROW_ID = "walletconnect"

/** Sent-transfer detail status */
export type WithdrawTxStatus = "pending" | "completed" | "failed"

export interface UseWithdrawIntegrationOptions {
  /** Current L2 balance in token units. Passed through to the amount screen. */
  balance: number
  /**
   * expo-router path to route the external-wallet deep-link return back to (the
   * "Connect your mobile wallet" path launches a wallet, which re-opens us via
   * the bare `zkmoney://` redirect — see `pendingWithdrawReturn` +
   * `app/+native-intent.tsx`). Set it on mounts living off the default tab (the
   * Send landing passes `/payments`); omit on the Home-tab mount, whose bare
   * return already resolves to Home.
   */
  returnRoute?: string
  /**
   * Fires after a saved L1 recipient is written or removed (edit-form save, a
   * named form submit, or a "Remove wallet?" confirm). Hosts wire it to their
   * `refreshL1WalletContacts` so the `recentWallets` prop reflects the change
   * immediately.
   */
  onRecentWalletsChanged?: () => void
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
  handleEditWallet: (event: {
    nativeEvent: {
      originalAddress: string
      provider: string
      provenance: "deposit-attested" | "saved-recipient"
      address: string
      alias: string
    }
  }) => void
  handleDeleteWallet: (event: {
    nativeEvent: {
      address: string
      provider: string
    }
  }) => void
  handleConnectWallet: () => void

  // Wallet picker (reused ReceiveWalletPicker) props.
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
  const { returnRoute, onRecentWalletsChanged } = options
  const router = useRouter()
  const withdrawFlow = useWithdrawFlow()

  // Live external-wallet connection (Reown/WalletConnect) — the same global
  // context the deposit + receive-from-eth flows use. The withdraw side reads
  // `connectedAddress` to use the connected wallet as the withdrawal RECIPIENT.
  const walletConnect = useWalletConnect()

  // Tracks the previous connectionStatus so the auto-navigate effect fires on
  // the not-connected → connected TRANSITION only (a stale "connected" from a
  // prior session must not auto-advance — mirrors useSIPADepositFlow).
  const prevConnectionStatus = useRef(walletConnect.connectionStatus)
  // True only between THIS picker initiating a connect and the resulting address
  // being consumed — scopes the shared global WC state's transition to the
  // instance that asked for it (Home + Send each mount their own integration).
  const connectInitiatedRef = useRef(false)

  const [onchainWithdrawVisible, setOnchainWithdrawVisibleRaw] = useState(false)
  const [walletPickerVisible, setWalletPickerVisibleRaw] = useState(false)
  const [withdrawFundsVisible, setWithdrawFundsVisibleRaw] = useState(false)

  // Landing mode for the OnchainWithdraw screen: "recent" (the picker, default
  // for the "To an Ethereum address" entry) or "form" (chat-bubble entry with a
  // prefilled address, or the connect-mobile-wallet entry with the connected
  // wallet's address prefilled).
  const [onchainStartMode, setOnchainStartMode] = useState<"recent" | "form">("recent")

  // Prefill applied when OnchainWithdraw lands in `.form`.
  const [prefillAddress, setPrefillAddress] = useState("")
  const [prefillAlias, setPrefillAlias] = useState("")
  const [prefillProvenance, setPrefillProvenance] = useState<
    "deposit-attested" | "saved-recipient"
  >("deposit-attested")

  // Live sent-transfer detail status, fed from WithdrawalStorage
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

  // ── Wallet picker list — mirrors useReceiveFromEth.walletsForUI ──

  const walletPickerItems = useMemo<WalletItemData[]>(() => {
    const named: WalletItemData[] = WALLETS.filter((w) => w.id !== TRUST_WALLET_ID).map((w) => ({
      id: w.id,
      name: w.name,
      imageUrl: w.image_url,
      // Badge the live session so a re-tap of it skips the deep-link round-trip
      // (handleWalletPickerTap uses the cached address — see its same-wallet path).
      isConnected:
        walletConnect.connectionStatus === "connected" && walletConnect.connectedWalletId === w.id,
      isRecent: false,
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
  }, [walletConnect.connectionStatus, walletConnect.connectedWalletId])

  // ── Detail status subscription ────────────────────────────
  // While on the in-flow detail step, mirror the active WithdrawalRecord's
  // phase onto txStatus (pending → completed/failed). The detached mining wait
  // + WithdrawalTrackingService drive the phase forward; onListChanged fires on
  // each transition. statusRemaining is a best-effort ETA fed from etaText at
  // the view layer.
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
      if (rec.phase === "done" || rec.phase === "recovered") setTxStatus("completed")
      else if (rec.phase === "failed") setTxStatus("failed")
      else setTxStatus("pending")
    }
    apply()
    return store.onListChanged(apply)
  }, [withdrawFlow.step, withdrawFlow.activeKey])

  // ── Live wallet connect → recipient form ─────────────────────────────────
  // Land the OnchainWithdraw `.form` on a connected wallet's
  // address. Reuses handleWalletPickerTap's proven prop ordering: set the
  // prefill in THIS commit, hide the picker (uncovering the recipient screen
  // already mounted underneath in `.recent`), then flip startMode recent→form
  // on the next frame so the prefill props reach the native VM first (the
  // startMode `.onChange` reads prefillAddress/prefillAlias to apply it; the
  // Expo bridge gives no inter-prop ordering guarantee within one commit).
  // Provenance is "deposit-attested" — the address came from a wallet the user
  // just authenticated in, not a free-typed string.
  const landConnectedRecipient = useCallback(
    (address: string, alias: string) => {
      if (!isAddress(address)) return
      // Re-focus the tab that hosts this flow. The external wallet re-foregrounds
      // the app via a bare `zkmoney://` redirect that `app/+native-intent.tsx`
      // tries to route back to the flow's tab — but that out-of-React redirect
      // does not reliably re-focus the tab for every wallet (MetaMask returns the
      // user to the default Home tab). So drive the navigation here too,
      // deterministically: this runs on the same event that fetched the address,
      // so a successful connect always lands the user back on the flow's tab.
      // `returnRoute` is the canonical URL path ("/payments") used by the
      // deep-link redirect, where route groups are transparent. Programmatic
      // navigation to a NativeTab, though, needs the explicit "(tabs)" group
      // segment — the codebase navigates to tabs via "/(tabs)/payments", and the
      // bare "/payments" does NOT focus the native tab. Build that form here.
      if (returnRoute) router.navigate(`/(tabs)${returnRoute}`)
      setPrefillAddress(getAddress(address))
      setPrefillAlias(alias)
      setPrefillProvenance("deposit-attested")
      setWalletPickerVisible(false)
      requestAnimationFrame(() => setOnchainStartMode("form"))
    },
    [returnRoute, router, setWalletPickerVisible],
  )

  // Auto-navigate: once the WC handshake initiated from this picker completes
  // (connectionStatus disconnected/connecting → connected, with an address),
  // land the recipient form. Mirrors useReceiveFromEth's picker→amount effect:
  // `prevConnectionStatus` gates it to the transition (a stale "connected" never
  // fires), `connectInitiatedRef` scopes the shared global WC state to the
  // instance that asked, and `walletPickerVisible` ensures the picker is still
  // up (it stays visible while the app backgrounds to the wallet — there is no
  // intermediate spinner screen, same as the deposit flow).
  useEffect(() => {
    const wasConnected = prevConnectionStatus.current === "connected"
    prevConnectionStatus.current = walletConnect.connectionStatus
    if (
      walletPickerVisible &&
      connectInitiatedRef.current &&
      !wasConnected &&
      walletConnect.connectionStatus === "connected" &&
      walletConnect.connectedAddress
    ) {
      connectInitiatedRef.current = false
      // Do NOT clear the return flag here. A wallet round-trip can deliver more
      // than one `zkmoney://` foreground; a later one arriving after a
      // clear would fall through `app/+native-intent.tsx` to the bare path and
      // bounce the user to Home. Mirror the Receive-from-Eth flow's
      // non-consuming model — the flag is disarmed on flow open/close (and on
      // Home-deposit open), with the TTL as the backstop.
      landConnectedRecipient(
        walletConnect.connectedAddress,
        walletConnect.connectedWalletName ?? "",
      )
    }
  }, [
    walletPickerVisible,
    walletConnect.connectionStatus,
    walletConnect.connectedAddress,
    walletConnect.connectedWalletName,
    landConnectedRecipient,
  ])

  // ── Imperative entry points ──────────────────────────────────────────────

  const openForLinkedWallet = useCallback(
    ({ address, alias }: { address: string; alias?: string }) => {
      if (!isAddress(address)) {
        Alert.alert("Invalid recipient", "This linked wallet has no valid L1 address.")
        return
      }
      // Fresh entry — drop any abandoned external-wallet return arm (both flows',
      // so a stale Receive-from-Eth arm can't hijack this withdraw's return).
      connectInitiatedRef.current = false
      clearWithdrawReturnPending()
      clearReceiveEthReturnPending()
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
    // Fresh entry — drop any abandoned external-wallet return arm (both flows',
    // so a stale Receive-from-Eth arm can't hijack this withdraw's return).
    connectInitiatedRef.current = false
    clearWithdrawReturnPending()
    clearReceiveEthReturnPending()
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
      logger.warn("[Withdraw] retry failed:", err)
      Alert.alert(
        "Retry failed",
        err instanceof Error ? err.message : "Could not re-check the withdrawal.",
      )
    }
  }, [])

  const openExplorer = useCallback((hash: string) => {
    void Linking.openURL(l1ExplorerTxUrl(hash)).catch((err) => {
      logger.warn("[Withdraw] open explorer failed:", err)
    })
  }, [])

  // ── OnchainWithdraw (picker + form) handlers ─────────────────────────────

  const handleOnchainWithdrawBack = useCallback(() => {
    // Closing the flow — disarm any external-wallet return so a late deep-link
    // can't pull the user back here.
    connectInitiatedRef.current = false
    clearWithdrawReturnPending()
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
        tokenSymbol: WALLET_TOKEN_SYMBOL,
      })
      // Persist the named recipient so it appears under "Recent" next time
      // (the recentWithdrawWallets memo reads these l1WalletContacts). Only
      // when the user actually named it.
      if (alias) {
        void upsertSavedL1WalletContact({ address: checksummed, name: alias }).then(() =>
          onRecentWalletsChanged?.(),
        )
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
    [onRecentWalletsChanged, setWithdrawFundsVisible, withdrawFlow],
  )

  // Save on the per-row "Edit wallet" form. Persists the new label/address on
  // the saved contact, then refreshes the hosts' recents. The native form
  // already gates Save on the address shape; failures here are the residual
  // cases (bad EIP-55 checksum, address collision with another saved row).
  const handleEditWallet = useCallback(
    (event: {
      nativeEvent: {
        originalAddress: string
        provider: string
        provenance: "deposit-attested" | "saved-recipient"
        address: string
        alias: string
      }
    }) => {
      const raw = event.nativeEvent.address.trim()
      if (!isAddress(raw)) {
        Alert.alert("Invalid address", "The edit was not saved — enter a valid L1 address.")
        return
      }
      const checksummed = getAddress(raw)
      updateSavedL1WalletContact({
        originalAddress: event.nativeEvent.originalAddress,
        provider: event.nativeEvent.provider,
        address: checksummed,
        name: event.nativeEvent.alias,
      })
        .then(() => onRecentWalletsChanged?.())
        .catch((err) => {
          logger.warn("[withdraw] edit wallet failed:", err)
          Alert.alert(
            "Couldn't save changes",
            err instanceof Error ? err.message : "Please try again.",
          )
        })
    },
    [onRecentWalletsChanged],
  )

  // Remove on the per-row "Remove wallet?" sheet. The native side already
  // showed the confirmation (and its success card, optimistically); this
  // persists the removal and refreshes the hosts' recents. On the unlikely
  // storage failure the refresh never fires, so the row simply stays.
  const handleDeleteWallet = useCallback(
    (event: { nativeEvent: { address: string; provider: string } }) => {
      deleteSavedL1WalletContact({
        address: event.nativeEvent.address,
        provider: event.nativeEvent.provider,
      })
        .then(() => onRecentWalletsChanged?.())
        .catch((err) => {
          logger.warn("[withdraw] remove wallet failed:", err)
          Alert.alert(
            "Couldn't remove wallet",
            err instanceof Error ? err.message : "Please try again.",
          )
        })
    },
    [onRecentWalletsChanged],
  )

  const handleConnectWallet = useCallback(() => {
    // Open the reused wallet picker over the OnchainWithdraw screen (which
    // stays mounted in `.recent` underneath). Reset the connect guard so a stale
    // arm from an abandoned earlier tap can't auto-land on the next connection.
    connectInitiatedRef.current = false
    setWalletPickerVisible(true)
  }, [setWalletPickerVisible])

  const handleWalletPickerTap = useCallback(
    async (event: { nativeEvent: { id: string } }) => {
      // Live external-wallet connect: open the wallet app, let the user approve,
      // and use the connected account address as the withdrawal recipient.
      // Mirrors useReceiveFromEth.handleWalletTap. The picker stays visible
      // while the app backgrounds to the wallet; the auto-navigate effect above
      // lands the recipient form once `connectedAddress` arrives on return.
      const id = event.nativeEvent.id

      // Generic "Wallet Connect" row → open the AppKit modal (no specific wallet).
      if (id === WALLETCONNECT_ROW_ID) {
        if (walletConnect.connectionStatus === "connected") {
          await walletConnect.disconnect()
        }
        if (returnRoute) markWithdrawReturnPending(returnRoute)
        connectInitiatedRef.current = true
        walletConnect.connect()
        return
      }

      const wallet = WALLETS.find((w) => w.id === id)
      if (!wallet) return

      // Same wallet already connected → reuse its address, skip the round-trip.
      if (
        walletConnect.connectionStatus === "connected" &&
        walletConnect.connectedWalletId === wallet.id &&
        walletConnect.connectedAddress
      ) {
        landConnectedRecipient(
          walletConnect.connectedAddress,
          walletConnect.connectedWalletName ?? wallet.name,
        )
        return
      }

      // Otherwise (re)connect: drop any stale session first so a leftover
      // address from a different wallet can't be mistaken for this one, arm the
      // deep-link return, then deep-link out (fire-and-forget — the effect picks
      // up the connection transition). Coinbase routes through AppKit's
      // CoinbaseConnector, which returns an account just like the WC v2 wallets.
      if (walletConnect.connectionStatus === "connected") {
        await walletConnect.disconnect()
      }
      if (returnRoute) markWithdrawReturnPending(returnRoute)
      connectInitiatedRef.current = true
      walletConnect.connect(wallet)
    },
    [walletConnect, returnRoute, landConnectedRecipient],
  )

  const handleWalletPickerBack = useCallback(() => {
    // Dismiss the picker; OnchainWithdraw remains visible underneath in `.recent`.
    // Disarm any in-flight connect so a late return can't surprise-land the form.
    connectInitiatedRef.current = false
    clearWithdrawReturnPending()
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
    connectInitiatedRef.current = false
    clearWithdrawReturnPending()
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
    handleEditWallet,
    handleDeleteWallet,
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
