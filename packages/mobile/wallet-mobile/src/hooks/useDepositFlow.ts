/**
 * useDepositFlow — owns the entire deposit flow previously inlined in
 * `app/(tabs)/index.tsx`. Manages:
 *
 *   - Visibility / step state for the four Native*View deposit screens
 *   - DepositStore subscription so the WalletHistory screen stays in sync
 *   - Cross-tab handler registration via BottomSheetContext (the Activity
 *     tab calls `onDepositFlowStart` / `onWalletHistoryOpen` to re-open
 *     the flow for a specific historical deposit)
 *   - Auto-navigation from "connect" → "detail" on WalletConnect handshake
 *   - The 12 callbacks driving the deposit screens (wallet tap, transfer
 *     manually, copy/share address, add funds, deposit again, back, etc.)
 *   - The 3 memos: `walletsForUI`, `manualTransferQrPayload`, and the
 *     large `walletHistoryProps` (historical + active + synthetic paths)
 *
 * Consumes `useWalletConnect()` for the underlying deposit/send actions and
 * `useBottomSheet()` for cross-tab wiring. Does NOT talk to the WalletConnect
 * session directly — that's still the context's job.
 *
 * Returns props grouped by target Native*View so the JSX call-site can
 * spread them with `{...depositFlow.walletDetailProps}`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Alert, Share } from "react-native"
import * as Clipboard from "expo-clipboard"
import type { Address } from "viem"

import { useBottomSheet } from "../contexts/BottomSheetContext"
import { useWalletConnect } from "../contexts/WalletConnectContext"
import { WALLETS, walletProviderSlug, type ListedWallet } from "../wallet/wallets"
import { getL1TokenAddress, TARGET_CHAIN } from "../wallet/config"
import { buildErc20TransferUriWithoutAmount } from "../wallet/eip681"
import {
  DEPOSIT_FLOW_MOCK_ADDRESS,
  DEPOSIT_FLOW_MOCK_BALANCE,
  DEPOSIT_FLOW_MOCK_ENABLED,
  NETWORK,
} from "../config"
import {
  asyncStorageAdapter,
  DepositStore,
  type DepositRecord,
  registerAwaitingFundsDeposit,
} from "../backend"
import {
  BridgeActivityFeed,
  type BridgeItem,
  groupBridgeHistory,
  bridgeGroupKey,
  WithdrawalStore,
} from "../backend/bridge"
import type { WalletItemData, WalletHistoryTransaction } from "../../modules/native-ui"

import {
  COINBASE_WALLET_ID,
  depositRecordToTransaction,
  truncateAddress,
  withdrawalRecordToTransaction,
} from "../utils/deposit/depositFlowHelpers"
import { useDepositViaEip681 } from "./useDepositViaEip681"
import { Network } from "@obsidion/sdk"

export type DepositStep = "connect" | "detail" | "history" | "manual"

const MOCK_DEPOSIT_TX_HASH =
  "0x000000000000000000000000000000000000000000000000000000000000dE90"

interface UseDepositFlowArgs {
  /** The user's ENS tag (e.g. "alice"), used to derive the stealth deposit
   *  address via the ENS gateway. Owned by `HomeWithAccount` because it
   *  comes from a per-mount `fetch` of the resolver endpoint. */
  userTag: string
  /** Called when a deposit completes — trigger balance refresh. */
  onDepositComplete?: () => void
}

export function useDepositFlow({ userTag, onDepositComplete }: UseDepositFlowArgs) {
  // Ref keeps the latest userTag so callbacks never read a stale closure.
  const userTagRef = useRef(userTag)
  useEffect(() => {
    userTagRef.current = userTag
  }, [userTag])

  const walletConnect = useWalletConnect()
  const sendDepositViaEip681 = useDepositViaEip681()
  const {
    setTabBarHidden,
    setDepositFlowStartHandler,
    setWalletHistoryOpenHandler,
    setDepositFlowStartWithWalletHandler,
  } = useBottomSheet()

  // ────────────────────────────────────────────────────────────────────────
  // State
  // ────────────────────────────────────────────────────────────────────────

  const [depositFlowVisible, setDepositFlowVisibleRaw] = useState(false)
  const [depositStep, setDepositStep] = useState<DepositStep>("connect")
  const [manualIsGenerating, setManualIsGenerating] = useState(false)
  const [depositAmount, setDepositAmount] = useState("")
  const [depositTxHash, setDepositTxHash] = useState<string | null>(null)
  const [depositTimestamp, setDepositTimestamp] = useState<number | null>(null)
  /** When non-null, WalletHistory renders a historical deposit from DepositStore
   *  rather than the active deposit state. */
  const [viewingDepositAddress, setViewingDepositAddress] = useState<string | null>(null)
  /** When the user picks a wallet that doesn't speak WalletConnect (Coinbase),
   *  we record the picked wallet here instead of going through `walletConnect.connect`.
   *  Drives the deposit-detail screen identity (name, image) and routes the
   *  Add-Funds button through the EIP-681 deeplink path instead of `sendDeposit`. */
  const [selectedExternalWallet, setSelectedExternalWallet] = useState<ListedWallet | null>(null)
  const [mockConnectedWallet, setMockConnectedWallet] = useState<ListedWallet | null>(null)
  /** Snapshot of all DepositStore records, kept in sync via subscription so
   *  the deposit-specific logic (active-record resolution, onDepositComplete
   *  bookkeeping) keeps working independently of the merged feed. */
  const [storeRecords, setStoreRecords] = useState<DepositRecord[]>(() =>
    DepositStore.get(asyncStorageAdapter).list(),
  )

  /** Snapshot of the merged deposits+withdrawals feed. Drives WalletHistory
   *  rendering — grouped by L1 address via `groupBridgeHistory`. */
  const [feedItems, setFeedItems] = useState<BridgeItem[]>(() => {
    const feed = BridgeActivityFeed.get(
      DepositStore.get(asyncStorageAdapter),
      WithdrawalStore.get(asyncStorageAdapter),
    )
    return feed.list()
  })

  // ────────────────────────────────────────────────────────────────────────
  // Effects
  // ────────────────────────────────────────────────────────────────────────

  useEffect(() => {
    const store = DepositStore.get(asyncStorageAdapter)
    let cancelled = false
    void store.load().then(() => {
      if (!cancelled) setStoreRecords(store.list())
    })
    const unsubscribe = store.onListChanged((records) => {
      if (!cancelled) setStoreRecords(records)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    const feed = BridgeActivityFeed.get(
      DepositStore.get(asyncStorageAdapter),
      WithdrawalStore.get(asyncStorageAdapter),
    )
    setFeedItems(feed.list())
    const unsubscribe = feed.onChanged((items) => setFeedItems(items))
    return () => {
      unsubscribe()
    }
  }, [])

  const setDepositFlowVisible = useCallback(
    (visible: boolean) => {
      setDepositFlowVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  /** Enter the manual-transfer step with a freshly-generated stealth address.
   *  Same backing call as enterDepositDetail, but no wallet connection is
   *  required — the user sends USDC from any external wallet themselves.
   *
   *  After generating the address, register an `awaiting_funds` deposit
   *  record so the gateway poller will detect the funding Transfer event
   *  and surface it in WalletHistory once funds arrive. The record is
   *  hidden from the UI until then.
   *
   *  Defined before openDepositFlow so the sandbox branch can reference it.
   */
  const handleTransferManually = useCallback(async () => {
    const tag = userTagRef.current
    console.log("[DepositFlow] handleTransferManually called, userTag:", JSON.stringify(tag))
    if (!tag) {
      console.error("[DepositFlow] userTag is empty! Cannot generate deposit address.")
      Alert.alert(
        "Error",
        "Tag not ready yet. Please wait for account setup to complete and try again.",
      )
      return
    }
    setManualIsGenerating(true)
    try {
      const deposit = await walletConnect.generateDepositAddress(tag)
      try {
        await registerAwaitingFundsDeposit(deposit.address)
      } catch (trackErr) {
        console.warn("[Manual] registerAwaitingFundsDeposit failed:", trackErr)
      }
      setDepositStep("manual")
    } catch (err) {
      console.error("[Manual] Failed to generate deposit address:", err)
      Alert.alert("Error", "Failed to get deposit address. Make sure the ENS gateway is running.")
    } finally {
      setManualIsGenerating(false)
    }
  }, [walletConnect])

  /**
   * Fresh-start the deposit flow: reset all transient state, clear any
   * stale WalletConnect session, and open the flow at the wallet picker.
   *
   * Used both by the Activity tab's "Deposit" entry (via
   * `setDepositFlowStartHandler`) and by the `NativeNewPaymentView`
   * "Deposit" button in index.tsx.
   *
   * The disconnect() call is important: without it, ConnectionsController.state
   * from a previous app run makes the auto-sync effect in WalletConnectContext
   * flip the reducer to "connected" on mount, which trips the transition
   * effect below and skips straight to the deposit amount screen — the user
   * never sees the wallet list. disconnect() is idempotent, so this is safe
   * even when there's no active session.
   */
  const openDepositFlow = useCallback(async () => {
    console.log(
      "[DepositFlow] openDepositFlow called, NETWORK:",
      NETWORK,
      "userTag:",
      JSON.stringify(userTag),
    )
    try {
      await walletConnect.disconnect()
    } catch (err) {
      console.warn("[DepositFlow] disconnect before open failed:", err)
    }

    setDepositAmount("")
    setDepositTxHash(null)
    setDepositTimestamp(null)
    setViewingDepositAddress(null)
    setSelectedExternalWallet(null)
    setMockConnectedWallet(null)
    walletConnect.resetTransaction()

    setDepositStep("connect")
    setDepositFlowVisible(true)
  }, [walletConnect, setDepositFlowVisible])

  // Register the deposit flow start handler for the BottomSheet context
  // so the Activity tab can re-open the flow.
  useEffect(() => {
    setDepositFlowStartHandler(openDepositFlow)
  }, [setDepositFlowStartHandler, openDepositFlow])

  // Register the WalletHistory open handler so other tabs (Activity) can ask
  // us to re-open the lifecycle screen for a specific historical deposit.
  useEffect(() => {
    setWalletHistoryOpenHandler((depositAddress) => {
      setViewingDepositAddress(depositAddress)
      setDepositStep("history")
      setDepositFlowVisible(true)
    })
  }, [setWalletHistoryOpenHandler, setDepositFlowVisible])

  // Register the deposit-with-wallet handler so the Activity tab can open
  // the deposit flow pre-connected to a specific WC wallet (skip picker).
  useEffect(() => {
    setDepositFlowStartWithWalletHandler(async (wallet) => {
      try {
        await walletConnect.disconnect()
      } catch {}
      setSelectedExternalWallet(null)
      setMockConnectedWallet(null)
      walletConnect.resetTransaction()
      setDepositStep("connect")
      walletConnect.connect(wallet)
      setDepositFlowVisible(true)
      // The auto-navigate effect will pick up the connection transition
      // and call enterDepositDetail() once the WC handshake completes.
    })
  }, [setDepositFlowStartWithWalletHandler, walletConnect, setDepositFlowVisible])

  // ────────────────────────────────────────────────────────────────────────
  // Callbacks
  // ────────────────────────────────────────────────────────────────────────

  /**
   * Enter the deposit detail step with a freshly-generated stealth address.
   *
   * Every transition into `depositStep: "detail"` goes through here. Two
   * reasons this must always regenerate:
   *   1. Each deposit must use a new CREATE2 address to preserve the stealth
   *      property — two deposits landing on the same address would be
   *      trivially linkable on-chain.
   *   2. `state.depositAddress` is reducer state and doesn't persist across
   *      cold starts, while the WalletConnect session does. Without this
   *      call, the user can reach "detail" with a null deposit address and
   *      `sendDeposit` throws "No deposit address generated".
   */
  const enterDepositDetail = useCallback(async () => {
    if (DEPOSIT_FLOW_MOCK_ENABLED) {
      setDepositStep("detail")
      return
    }

    try {
      await walletConnect.generateDepositAddress(userTagRef.current)
      setDepositStep("detail")
    } catch (err) {
      console.error("[Deposit] Failed to generate deposit address:", err)
      Alert.alert("Error", "Failed to get deposit address. Make sure the ENS gateway is running.")
    }
  }, [walletConnect])

  const handleRefreshDepositAddress = useCallback(async () => {
    setManualIsGenerating(true)
    try {
      const deposit = await walletConnect.generateDepositAddress(userTagRef.current)
      // Same as handleTransferManually — start tracking the new address so
      // the gateway poll loop sees any future Transfer. The previously-
      // generated address is left in awaiting_funds (still invisible, still
      // polled) in case the user already shared it with someone.
      try {
        await registerAwaitingFundsDeposit(deposit.address)
      } catch (trackErr) {
        console.warn("[Manual] registerAwaitingFundsDeposit failed:", trackErr)
      }
    } catch (err) {
      console.error("[Manual] Failed to refresh deposit address:", err)
      Alert.alert("Error", "Failed to refresh deposit address.")
    } finally {
      setManualIsGenerating(false)
    }
  }, [walletConnect])

  const handleCopyDepositAddress = useCallback(async () => {
    const address = walletConnect.depositAddress?.address
    if (!address) return
    try {
      await Clipboard.setStringAsync(address)
    } catch (err) {
      console.warn("[Manual] Clipboard copy failed:", err)
    }
  }, [walletConnect.depositAddress])

  /**
   * EIP-681 URI the QR encodes AND the Share button shares. Wallets like
   * MetaMask, Rainbow, and Trust parse this format and pre-fill the
   * transfer screen with the network, token, and recipient. The amount is
   * intentionally omitted so the user enters it on their sending wallet.
   *
   * Falls back to the plain address when there's no deposit address yet,
   * so the Share button and QR still degrade gracefully.
   */
  const manualTransferQrPayload = useMemo(() => {
    const address = walletConnect.depositAddress?.address
    if (!address) return ""
    return buildErc20TransferUriWithoutAmount({
      token: getL1TokenAddress(),
      chainId: TARGET_CHAIN.id,
      to: address as Address,
    })
  }, [walletConnect.depositAddress])

  const handleShareDepositAddress = useCallback(async () => {
    if (!manualTransferQrPayload) return
    try {
      await Share.share({ message: manualTransferQrPayload })
    } catch (err) {
      console.warn("[Manual] Share failed:", err)
    }
  }, [manualTransferQrPayload])

  const handleManualBack = useCallback(() => {
    setDepositStep("connect")
  }, [])

  // Auto-navigate from manual transfer → wallet history when deposit is detected.
  // The DepositTrackingService transitions the record from `awaiting_funds` to
  // `detecting` once the SweepPoller sees funds on the stealth address. When that
  // happens, switch to the history screen so the user sees the deposit progress.
  useEffect(() => {
    if (depositStep !== "manual" || !depositFlowVisible) return
    const currentAddr = walletConnect.depositAddress?.address?.toLowerCase()
    if (!currentAddr) return

    const record = storeRecords.find(
      (r) =>
        r.depositAddress.toLowerCase() === currentAddr &&
        r.phase !== "awaiting_funds" &&
        r.phase !== "expired",
    )
    if (record) {
      console.log("[DepositFlow] Deposit detected, navigating to history:", record.phase)
      setDepositStep("history")
    }
  }, [depositStep, depositFlowVisible, walletConnect.depositAddress, storeRecords])

  // Trigger balance refresh when a deposit completes (L2 claim succeeded).
  const completedDepositsRef = useRef(new Set<string>())
  useEffect(() => {
    if (!onDepositComplete) return
    for (const record of storeRecords) {
      if (record.phase === "done" && !completedDepositsRef.current.has(record.depositAddress)) {
        completedDepositsRef.current.add(record.depositAddress)
        console.log(
          "[DepositFlow] Deposit completed, triggering balance refresh:",
          record.depositAddress.slice(0, 10),
        )
        onDepositComplete()
      }
    }
  }, [storeRecords, onDepositComplete])

  // Auto-navigate to wallet detail when connection status changes to "connected".
  // Only triggers on the transition — not when already connected and navigating back.
  const prevConnectionStatus = useRef(walletConnect.connectionStatus)
  useEffect(() => {
    const wasConnected = prevConnectionStatus.current === "connected"
    prevConnectionStatus.current = walletConnect.connectionStatus

    if (
      depositFlowVisible &&
      depositStep === "connect" &&
      !wasConnected &&
      walletConnect.connectionStatus === "connected" &&
      walletConnect.connectedAddress
    ) {
      void enterDepositDetail()
    }
  }, [
    depositFlowVisible,
    depositStep,
    walletConnect.connectionStatus,
    walletConnect.connectedAddress,
    enterDepositDetail,
  ])

  // Prepare wallet list data for the connect screen. Gate `isConnected` on
  // `connectionStatus === "connected"` — not just the id match — so the
  // badge only appears AFTER the AppKit sync effect confirms the wallet is
  // actually connected. `connectedWalletId` is set synchronously on tap
  // (during "connecting") so downstream code can look up the wallet's image
  // for deposit records, but the connect screen should only show the
  // "Connected" pill for a real, established connection.
  const walletsForUI: WalletItemData[] = useMemo(
    () =>
      WALLETS.map((w) => ({
        id: w.id,
        name: w.name,
        imageUrl: w.image_url,
        isConnected:
          (DEPOSIT_FLOW_MOCK_ENABLED && mockConnectedWallet?.id === w.id) ||
          (walletConnect.connectionStatus === "connected" && walletConnect.connectedWalletId === w.id),
        isRecent: false,
      })),
    [mockConnectedWallet, walletConnect.connectionStatus, walletConnect.connectedWalletId],
  )

  const handleWalletTap = useCallback(
    async (event: { nativeEvent: { id: string } }) => {
      const wallet = WALLETS.find((w) => w.id === event.nativeEvent.id)
      if (!wallet) return

      if (DEPOSIT_FLOW_MOCK_ENABLED) {
        setSelectedExternalWallet(null)
        setMockConnectedWallet(wallet)
        walletConnect.resetTransaction()
        setDepositStep("detail")
        return
      }

      // Coinbase Wallet doesn't speak WalletConnect v2 — its MWP requires a
      // Universal Link callback we don't have set up. Skip the WC handshake
      // entirely and route through the EIP-681 deeplink path: just record
      // the picked wallet and jump straight to the deposit detail screen.
      // The deposit-flow `enterDepositDetail` already calls
      // `generateDepositAddress`, so the stealth address is registered with
      // the gateway by the time the user types an amount.
      if (wallet.id === COINBASE_WALLET_ID) {
        if (walletConnect.connectionStatus === "connected") {
          await walletConnect.disconnect()
        }
        setSelectedExternalWallet(wallet)
        void enterDepositDetail()
        return
      }

      if (
        walletConnect.connectionStatus === "connected" &&
        walletConnect.connectedWalletId === wallet.id
      ) {
        // Same wallet already connected — go straight to detail
        void enterDepositDetail()
      } else {
        // Different wallet or not connected — disconnect first if needed, then connect
        if (walletConnect.connectionStatus === "connected") {
          await walletConnect.disconnect()
        }
        setSelectedExternalWallet(null)
        walletConnect.connect(wallet)
      }
    },
    [walletConnect, enterDepositDetail],
  )

  const handleOtherWalletsTap = useCallback(async () => {
    if (walletConnect.connectionStatus === "connected") {
      await walletConnect.disconnect()
    }
    walletConnect.connect()
  }, [walletConnect])

  const handleDepositAddFunds = useCallback(
    async (event: { nativeEvent: { amount: string } }) => {
      // Capture the amount synchronously — the synthetic event is recycled
      // after the handler returns, so reading event.nativeEvent.amount after
      // the await would throw "this synthetic event has been nullified".
      const amount = event.nativeEvent.amount
      try {
        if (DEPOSIT_FLOW_MOCK_ENABLED) {
          setDepositAmount(amount)
          setDepositTxHash(MOCK_DEPOSIT_TX_HASH)
          setDepositTimestamp(Date.now())
          setViewingDepositAddress(null)
          setDepositStep("history")
          return
        }

        if (selectedExternalWallet) {
          // EIP-681 deeplink path (Coinbase, etc.). No tx hash comes back —
          // the deposit tracker polls /deposit-status by stealth address.
          // Stay on the detail screen — we don't know if the user signed
          // until the gateway sees the on-chain Transfer. The deposit is
          // tracked at `awaiting_funds` in the background and will appear
          // in the Activity tab once funds are confirmed.
          await sendDepositViaEip681(amount)
          return
        }

        // WalletConnect path (Rainbow, MetaMask): existing flow.
        const hash = await walletConnect.sendDeposit(amount)
        setDepositAmount(amount)
        setDepositTxHash(hash)
        setDepositTimestamp(Date.now())
        setViewingDepositAddress(null) // active mode
        setDepositStep("history")
      } catch (err: any) {
        const message = err?.shortMessage ?? err?.message ?? "Transaction failed"
        Alert.alert("Transaction Error", message)
      }
    },
    [walletConnect, selectedExternalWallet, sendDepositViaEip681],
  )

  const handleDepositAgain = useCallback(async () => {
    walletConnect.resetTransaction()
    setDepositTxHash(null)
    setDepositAmount("")
    setDepositTimestamp(null)
    setViewingDepositAddress(null)
    // Note: keep selectedExternalWallet — the user is staying in the same
    // wallet flow, just doing another deposit. enterDepositDetail will
    // generate a fresh stealth address.
    await enterDepositDetail()
  }, [walletConnect, enterDepositDetail])

  const handleDepositBack = useCallback(() => {
    setDepositFlowVisible(false)
    setDepositStep("connect")
    setViewingDepositAddress(null)
    setSelectedExternalWallet(null)
    setMockConnectedWallet(null)
  }, [setDepositFlowVisible])

  // ────────────────────────────────────────────────────────────────────────
  // walletHistoryProps — the big one
  // ────────────────────────────────────────────────────────────────────────

  /**
   * Props for `<NativeWalletHistoryView>`. Single source of truth: always
   * read from `storeRecords` (kept fresh by `depositStore.onListChanged`)
   * when a record exists. The lookup key is either the user-selected
   * historical deposit (Activity tab tap) or the active deposit address.
   *
   * Falls back to a synthetic transaction built from `walletConnect.txStatus`
   * for the brief pre-store window (idle / awaiting_signature / pending
   * before `DepositTrackingService.track()` writes the first record).
   */
  const walletHistoryProps = useMemo(() => {
    const lookupKey =
      viewingDepositAddress?.toLowerCase() ??
      walletConnect.depositAddress?.address?.toLowerCase() ??
      null

    // Hide `awaiting_funds` and `expired` records from the WalletHistory screen.
    // `awaiting_funds` is for EIP-681 deposits whose funds have not yet been
    // observed on-chain — they become visible (phase: detecting) once the
    // gateway captures the funding Transfer event. `expired` is for intents
    // the user abandoned past the DepositTrackingService TTL — they stay in
    // the store for potential revival on next app start but are hidden until
    // reviveExpired() promotes them back into a live phase.
    // Until then, both fall through to the synthetic in-flight bubble (which
    // shows "Sending…" / "Awaiting signature…" via txStatus).
    const record = lookupKey
      ? storeRecords.find(
          (r) =>
            r.depositAddress.toLowerCase() === lookupKey &&
            r.phase !== "awaiting_funds" &&
            r.phase !== "expired",
        )
      : null

    if (record) {
      // Merged grouping keyed by `(provider, address)` — same address linked
      // from two providers produces two threads. Group key derives from the
      // record's own walletProvider (post-bridge.migration.v1) or "unknown"
      // for legacy records that haven't been backfilled yet.
      const walletAddrLower = record.walletAddress?.toLowerCase() ?? ""
      const provider = record.walletProvider ?? "unknown"
      const groups = groupBridgeHistory(feedItems)
      const group = groups.find((g) => g.key === bridgeGroupKey(provider, walletAddrLower))
      // Render oldest-first so the most recent item sits at the bottom of the
      // chat-style list. `groupBridgeHistory` returns newest-first; reverse
      // for display without mutating.
      const members = group
        ? [...group.items].reverse()
        : [{ kind: "deposit" as const, record }]

      const walletAddressFull =
        group?.walletAddress ?? record.walletAddress ?? walletConnect.connectedAddress ?? ""

      return {
        walletName:
          group?.label ?? record.walletName ?? walletConnect.connectedWalletName ?? "Wallet",
        walletAddress: walletAddressFull ? truncateAddress(walletAddressFull) : "",
        walletAddressFull,
        walletProvider: provider,
        walletImageUrl:
          group?.walletImageUrl ??
          record.walletImageUrl ??
          walletConnect.connectedWalletIcon ??
          WALLETS.find((w) => w.id === walletConnect.connectedWalletId)?.image_url,
        transactions: members.map((item) =>
          item.kind === "deposit"
            ? depositRecordToTransaction(item.record)
            : withdrawalRecordToTransaction(item.record),
        ),
      }
    }

    // Pre-store window: no DepositRecord yet but the user is mid-flow.
    // Build a synthetic tx from the active wallet-connect state so the UI
    // can show "Sending" / awaiting signature before the tracker takes over.
    const transactions: WalletHistoryTransaction[] =
      depositAmount && depositTimestamp !== null
        ? (() => {
            const date = new Date(depositTimestamp)
            return [
              {
                id: depositTxHash ?? `pending-${depositTimestamp}`,
                type: "deposit" as const,
                amount: `$${depositAmount}`,
                timeLabel: date.toLocaleTimeString(undefined, {
                  hour: "2-digit",
                  minute: "2-digit",
                  hour12: false,
                }),
                dateLabel: date.toLocaleDateString(undefined, {
                  day: "2-digit",
                  month: "long",
                }),
                status: DEPOSIT_FLOW_MOCK_ENABLED ? "pending" : walletConnect.txStatus,
                errorMessage: walletConnect.txError ?? undefined,
                bridgePhase: "",
              },
            ]
          })()
        : []

    const mockAddress = DEPOSIT_FLOW_MOCK_ENABLED ? DEPOSIT_FLOW_MOCK_ADDRESS : ""
    const mockWallet = DEPOSIT_FLOW_MOCK_ENABLED ? mockConnectedWallet : null

    return {
      walletName: mockWallet?.name ?? walletConnect.connectedWalletName ?? "Wallet",
      walletAddress: truncateAddress(mockAddress || (walletConnect.connectedAddress ?? "")),
      walletAddressFull: mockAddress || (walletConnect.connectedAddress ?? ""),
      walletProvider:
        (mockWallet?.id ? walletProviderSlug(mockWallet.id) : null) ??
        walletProviderSlug(walletConnect.connectedWalletId) ??
        "unknown",
      walletImageUrl:
        mockWallet?.image_url ??
        walletConnect.connectedWalletIcon ??
        WALLETS.find((w) => w.id === walletConnect.connectedWalletId)?.image_url,
      transactions,
    }
  }, [
    viewingDepositAddress,
    storeRecords,
    feedItems,
    walletConnect.depositAddress,
    walletConnect.connectedWalletName,
    walletConnect.connectedAddress,
    walletConnect.connectedWalletId,
    walletConnect.connectedWalletIcon,
    walletConnect.txStatus,
    walletConnect.txError,
    mockConnectedWallet,
    depositAmount,
    depositTimestamp,
    depositTxHash,
  ])

  // ────────────────────────────────────────────────────────────────────────
  // Grouped props for the four Native*View components
  // ────────────────────────────────────────────────────────────────────────

  const connectWalletProps = {
    wallets: walletsForUI,
    connectionStatus: walletConnect.connectionStatus,
    connectedWalletId: walletConnect.connectedWalletId ?? undefined,
    onWalletTap: handleWalletTap,
    onOtherWalletsTap: handleOtherWalletsTap,
    onTransferManuallyTap: handleTransferManually,
    onBack: () => setDepositFlowVisible(false),
  }

  const walletDetailProps = {
    walletName:
      mockConnectedWallet?.name ??
      selectedExternalWallet?.name ??
      walletConnect.connectedWalletName ??
      "Wallet",
    walletAddress: mockConnectedWallet
      ? truncateAddress(DEPOSIT_FLOW_MOCK_ADDRESS)
      : selectedExternalWallet
      ? "" // EIP-681 path: we don't know the user's address until they sign
      : truncateAddress(walletConnect.connectedAddress ?? ""),
    walletImageUrl:
      mockConnectedWallet?.image_url ??
      selectedExternalWallet?.image_url ??
      walletConnect.connectedWalletIcon ??
      WALLETS.find((w) => w.id === walletConnect.connectedWalletId)?.image_url,
    recipientName: userTag ? userTag : "You",
    recipientHandle: userTag ? `@${userTag}.zk.money` : "",
    balance:
      DEPOSIT_FLOW_MOCK_ENABLED && mockConnectedWallet
        ? `$${parseFloat(DEPOSIT_FLOW_MOCK_BALANCE).toFixed(4)}`
        : walletConnect.balance !== null
          ? `$${parseFloat(walletConnect.balance).toFixed(4)}`
          : "—",
    balanceLoading:
      DEPOSIT_FLOW_MOCK_ENABLED && mockConnectedWallet
        ? false
        : walletConnect.balanceStatus === "loading",
    currency: "USDC",
    txStatus: walletConnect.txStatus,
    onAddFundsTap: handleDepositAddFunds,
    onAmountChipTap: () => {},
    onBack: () => setDepositStep("connect"),
  }

  const walletHistoryViewProps = {
    walletName: walletHistoryProps.walletName,
    walletAddress: walletHistoryProps.walletAddress,
    walletImageUrl: walletHistoryProps.walletImageUrl,
    transactions: walletHistoryProps.transactions,
    onDepositAgainTap: handleDepositAgain,
    onWithdrawTap: () => {},
    onBack: handleDepositBack,
  }

  const manualTransferProps = {
    depositAddress: walletConnect.depositAddress?.address ?? "",
    tokenSymbol: "USDC",
    networkName: NETWORK === Network.SANDBOX ? "Anvil (Local)" : "Ethereum (ERC20)",
    qrPayload: manualTransferQrPayload,
    isGenerating: manualIsGenerating,
    onCopyTap: handleCopyDepositAddress,
    onShareTap: handleShareDepositAddress,
    onRefreshTap: handleRefreshDepositAddress,
    onBack: handleManualBack,
  }

  return {
    depositFlowVisible,
    depositStep,
    /** Open the deposit flow from scratch (resets all state, disconnects WC). */
    openDepositFlow,
    connectWalletProps,
    walletDetailProps,
    walletHistoryViewProps,
    /** Full (un-truncated) address of the wallet currently shown in history.
     *  Used by the withdraw flow — `walletHistoryViewProps.walletAddress` is
     *  truncated for display and isn't a valid address. */
    walletHistoryAddressFull: walletHistoryProps.walletAddressFull,
    /** Provider slug of the wallet currently shown in history. Used by the
     *  home-tab ContactDetail rendering to scope the bridge feed to a single
     *  (provider, address) thread. Defaults to "unknown" when missing. */
    walletHistoryProvider: walletHistoryProps.walletProvider,
    manualTransferProps,
    /** Re-enter the active deposit detail step from a wallet-mode thread's
     *  Deposit CTA. Wraps `handleDepositAgain`. */
    handleDepositAgain,
    /** Close the deposit flow entirely (back from the wallet-mode thread). */
    handleDepositBack,
  }
}
