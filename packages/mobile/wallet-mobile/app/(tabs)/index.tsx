import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import {
  View,
  StyleSheet,
  Share,
  TouchableOpacity,
  Text,
  Linking,
  ActivityIndicator,
  Alert,
} from "react-native"
import { setSecureClipboardString } from "../../modules/secure-clipboard"
import { useRouter } from "expo-router"
import {
  useAccountContext,
  useAztecContext,
  useBalance,
  useTransactions,
  useAssetContext,
  ContactStorage,
  DepositStorage,
  type DepositRecord,
  WithdrawalStorage,
  type WithdrawalRecord,
  type Contact,
  isZeroAddress,
} from "@obsidion/front-core"
import { ContractService } from "@obsidion/sdk"
import { IS_TEST_ACCOUNT } from "../../src/config"
import { seedTestTags } from "../../src/utils/seedTestTags"
import {
  NativeHomeView,
  NativeConnectWalletView,
  NativeWalletDetailView,
  NativeContactDetailView,
  NativeManualTransferView,
  NativeNotificationsView,
  NativeQRView,
  NativeQRScannerView,
  NativeStoryView,
  NativeTxDetailView,
  NativeRequestResultSheetView,
  type NativeContactPayload,
  type NativeTxDetailDTO,
  type NativeHomeTransactionDTO,
} from "../../modules/native-ui"
import { buildChatMessages, type SelectedContact } from "../../src/utils/paymentsChat"
import { qrPayloadDisplayLabel } from "../../src/utils/qrPayload"
import { useQRHandshakeShare } from "../../src/hooks/useQRHandshakeShare"
import { useQRHandshakeScan } from "../../src/hooks/useQRHandshakeScan"
import { avatarColorsForTag } from "../../src/utils/avatarColors"
import {
  WithdrawFlowNative,
  type WithdrawFlowHandle,
  buildRecentWithdrawWallets,
} from "../../src/components/WithdrawFlow"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"

import { useDepositFlow } from "../../src/hooks/useDepositFlow"
import { useHomeAppNotifications } from "../../src/hooks/useHomeAppNotifications"
import { useContactsDirectory } from "../../src/hooks/useContactsDirectory"
import {
  splitHomeTransactions,
  transformDeposits,
  transformInFlightDeposits,
  transformInFlightWithdrawals,
  transformTransactions,
  transformWithdrawals,
  useBridgeTerminalFlashTick,
} from "../activity"
import { asyncStorageAdapter } from "../../src/platform"
import { runReceiveCatchUp } from "../../src/backend/receiveCatchUp"
import { registerBridgeNotificationTargets } from "../../src/platform/notifications/bridgeNotificationTarget"
import {
  buildBridgeTxDetailDTO,
  enrichTxDetailWithContact,
  isRealWalletLabel,
  resolveContactByCounterparty,
} from "../../src/platform/bridge"
import { useUserProfile } from "../../src/profile/useUserProfile"
import { useRefundFlow } from "../../src/refund/useRefundFlow"
import { RefundProgressOverlay } from "../../src/refund/RefundProgressOverlay"
import { useRequestResult } from "../../src/requests/RequestResultProvider"
import { usePaymentRequests } from "../../src/hooks/usePaymentRequests"
import { useRequestRowActions } from "../../src/hooks/useRequestRowActions"
import { useMinuteTick } from "../../src/hooks/useMinuteTick"
import { transformPaymentRequests } from "../../src/utils/requestRows"

registerBridgeNotificationTargets()

// ─── Top-overlay coordinator ─────────────────────────────────────────────────
//
// The 4 V2 sub-screens (Notifications / QR / Story / TxDetail) are mutually
// exclusive — at most one is visible at a time. The reducer keeps
// `active`, `hasUnviewedStory`, and `selectedTx` in lock-step so the
// completion path for Story (flip active→null AND hasUnviewedStory→false)
// lands in one render batch without the intermediate frame that separate
// useState calls would produce.

// TODO(receive-flow cleanup): the "qr" (Home QR-display) and "story" overlays are
// now unreachable after the redesign — nothing dispatches SHOW for them.
// In a dedicated cleanup PR, story should be removed.
// TBD determined if QR should be added again on the home screen
type TopOverlay = "notifications" | "qr" | "qrScanner" | "story" | "txDetail" | null

interface TopOverlayState {
  active: TopOverlay
  hasUnviewedStory: boolean
  selectedTx: NativeTxDetailDTO | null
}

type TopOverlayAction =
  | { type: "SHOW"; overlay: Exclude<TopOverlay, null> }
  | { type: "HIDE" }
  | { type: "STORY_COMPLETE" }
  | { type: "TX_DETAIL_SELECT"; tx: NativeTxDetailDTO }

function topOverlayReducer(state: TopOverlayState, action: TopOverlayAction): TopOverlayState {
  switch (action.type) {
    case "SHOW":
      return { ...state, active: action.overlay, selectedTx: null }
    case "HIDE":
      return { ...state, active: null, selectedTx: null }
    case "STORY_COMPLETE":
      return { ...state, active: null, hasUnviewedStory: false }
    case "TX_DETAIL_SELECT":
      return { ...state, active: "txDetail", selectedTx: action.tx }
  }
}

const initialTopOverlay: TopOverlayState = {
  active: null,
  hasUnviewedStory: true,
  selectedTx: null,
}

// Singletons — shared with the Activity tab; safe to re-fetch here because
// `DepositStorage.get()` / `WithdrawalStorage.get()` return the same instances.
const homeDepositStore = DepositStorage.get(asyncStorageAdapter)
const homeWithdrawalStore = WithdrawalStorage.get(asyncStorageAdapter)

function HomeWithAccount() {
  const { obsidionAccount } = useAccountContext()
  const { rollupAddress } = useAztecContext()
  const { totalBalanceUsd } = useBalance()
  const { loadAssets, assetsLoading, tokenService } = useAssetContext()
  const { transactions } = useTransactions(obsidionAccount)
  const {
    setSheetVisible,
    setTabBarHidden,
    setWithdrawFlowStartForLinkedWalletHandler,
    setWithdrawFlowStartHandler,
  } = useBottomSheet()
  const router = useRouter()

  useEffect(() => {
    if (IS_TEST_ACCOUNT && rollupAddress) {
      seedTestTags(rollupAddress).catch((err) =>
        console.warn("[seedTestTags]", err instanceof Error ? err.message : err),
      )
    }
  }, [rollupAddress])

  // Cold-start balance fetch. The `useAsset` hook in front-core fires its
  // own `loadAssets` when `tokenService` is first created, but on a fresh
  // app load that call can land before `ContractService` has resolved the
  // USDC address from the registry. The resulting `initialTokens` ends
  // up empty, `loadAssets` hits its `tokensToLoad.length === 0` early-
  // return, and `assets` is set to `[]` — leaving the home-screen balance
  // stuck at $0.00 until the user pulls to refresh.
  //
  // Re-trigger the same fetch path as pull-to-refresh once `tokenService`
  // is non-null. That's the right gate (not `obsidionAccount`) because:
  //   1. `loadAssets` closes over `tokenService` and early-returns when
  //      it's null — firing before then accomplishes nothing.
  //   2. `TokenService.create` requires `ContractService` to look up the
  //      token's contract address, so by the time `tokenService` is set
  //      we know the registry is cached and `getContractAddress("assertedToken")`
  //      will resolve immediately.
  // One-shot ref guard so this doesn't re-fire on every render; the
  // `assetsLoading` gate inside `loadAssets` dedupes any racing call.
  const coldStartBalanceFiredRef = useRef(false)
  // Stays false from mount until the cold-start fetch settles
  // (success OR failure). ORed into `isRefreshing` below so the
  // balance text shimmers from the very first frame instead of
  // briefly rendering normally while we wait for `tokenService` and
  // the first `loadAssets` call to fire.
  const [coldStartBalanceSettled, setColdStartBalanceSettled] = useState(false)
  useEffect(() => {
    if (!tokenService || coldStartBalanceFiredRef.current) return
    coldStartBalanceFiredRef.current = true
    void (async () => {
      try {
        const usdcAddr = await ContractService.getInstance().getContractAddress("assertedToken")
        if (!usdcAddr) return
        await loadAssets({
          tokensToUpdateBalance: [
            {
              address: usdcAddr.toString(),
              symbol: "USDC",
              decimals: 6,
              name: "USDC",
            },
          ],
        })
      } catch (err) {
        console.warn("[Home] cold-start balance fetch failed:", err)
      } finally {
        setColdStartBalanceSettled(true)
      }
    })()
  }, [tokenService, loadAssets])

  const { currentWalletIdentity } = useUserProfile()
  const userTag = currentWalletIdentity.tag

  // ─── Deposit flow ────────────────────────────────────────────────────────

  const handleDepositComplete = useCallback(async () => {
    // ASSET_CONSTANTS handled inside the deposit flow; here we just bump the
    // wallet balance once the flow's done.
    const usdcAddr = await ContractService.getInstance().getContractAddress("assertedToken")
    if (usdcAddr) {
      loadAssets({
        bypassLoadingCheck: true,
        tokensToUpdateBalance: [
          {
            address: usdcAddr.toString(),
            symbol: "USDC",
            decimals: 6,
            name: "USDC",
          },
        ],
      })
    }
  }, [loadAssets])

  const depositFlow = useDepositFlow({
    userTag,
    onDepositComplete: handleDepositComplete,
  })
  const connectWalletVisible =
    depositFlow.depositFlowVisible && depositFlow.depositStep === "connect"

  const withdrawRef = useRef<WithdrawFlowHandle>(null)
  const [withdrawFlowActive, setWithdrawFlowActive] = useState(false)

  useEffect(() => {
    setWithdrawFlowStartForLinkedWalletHandler((params) => {
      withdrawRef.current?.openForLinkedWallet(params)
    })
    return () => {
      setWithdrawFlowStartForLinkedWalletHandler(() => { })
    }
  }, [setWithdrawFlowStartForLinkedWalletHandler])

  useEffect(() => {
    setWithdrawFlowStartHandler(() => {
      withdrawRef.current?.openSendToL1()
    })
    return () => {
      setWithdrawFlowStartHandler(() => { })
    }
  }, [setWithdrawFlowStartHandler])

  const l2UsdcBalance = useMemo(() => {
    const parsed = parseFloat(totalBalanceUsd)
    return Number.isFinite(parsed) ? parsed : 0
  }, [totalBalanceUsd])

  // ─── V2 Home props ──────────────────────────────────────────────────────

  const [deposits, setDeposits] = useState<DepositRecord[]>(() => homeDepositStore.list())
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>(() =>
    homeWithdrawalStore.list(),
  )
  const [l1WalletContacts, setL1WalletContacts] = useState<Contact[]>([])

  const refreshL1WalletContacts = useCallback(async () => {
    const contactStorage = ContactStorage.get()
    await contactStorage.initialize()
    const entries = await contactStorage.getEntries()
    setL1WalletContacts(
      entries.filter((entry) => (entry.addressKind ?? "aztec-l2") === "ethereum-l1"),
    )
  }, [])

  useEffect(() => {
    let cancelled = false
    void homeDepositStore.load().then(() => {
      if (!cancelled) setDeposits(homeDepositStore.list())
    })
    const unsubscribe = homeDepositStore.onListChanged((records) => {
      if (!cancelled) setDeposits(records)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    refreshL1WalletContacts().catch(console.warn)
  }, [deposits, refreshL1WalletContacts])

  useEffect(() => {
    let cancelled = false
    void homeWithdrawalStore.load().then(() => {
      if (!cancelled) setWithdrawals(homeWithdrawalStore.list())
    })
    const unsubscribe = homeWithdrawalStore.onListChanged((records) => {
      if (!cancelled) setWithdrawals(records)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  const visibleDeposits = useMemo(
    () => deposits.filter((d) => d.phase !== "awaiting_funds" && d.phase !== "expired"),
    [deposits],
  )
  const terminalFlashTick = useBridgeTerminalFlashTick(visibleDeposits, withdrawals)

  const recentWithdrawWallets = useMemo(
    () => buildRecentWithdrawWallets(l1WalletContacts, visibleDeposits),
    [l1WalletContacts, visibleDeposits],
  )

  const contactsDirectoryForTx = useContactsDirectory()
  const { lookupByAddress, refresh: refreshContacts } = contactsDirectoryForTx
  const resolveTag = useCallback((addr: string) => lookupByAddress(addr)?.tag, [lookupByAddress])
  // Row-avatar resolver — see `ContactAvatarResolver`. Emits the saved
  // contact's name + stable colour gradient seed so the list-row avatar
  // matches the tx-details hero. Tolerates both address- and tag-shaped
  // counterparties — receive rows carry `tx.from` as a tag, not an L2
  // address, so an address-only lookup misses them.
  const resolveContactAvatar = useCallback(
    (value: string) => {
      const row = resolveContactByCounterparty(value, contactsDirectoryForTx)
      if (!row) return undefined
      return { name: row.name, colorHex: avatarColorsForTag(row.id) }
    },
    [contactsDirectoryForTx],
  )

  // Deposit-row label resolver — see `WalletLabelResolver`. Resolves a deposit's
  // funding wallet to its saved L1 contact label so a deposit from a saved
  // wallet reads with the user's label, mirroring the withdrawal side.
  const resolveWalletLabel = useCallback(
    (address: string | undefined): string | undefined => {
      if (!address) return undefined
      const needle = address.toLowerCase()
      const row = contactsDirectoryForTx.contacts.find(
        (c) => c.addressKind === "ethereum-l1" && c.address.toLowerCase() === needle,
      )
      return row && isRealWalletLabel(row.name) ? row.name : undefined
    },
    [contactsDirectoryForTx],
  )

  const mergedTransactions = useMemo<NativeHomeTransactionDTO[]>(
    () => [
      ...transformTransactions(transactions, resolveTag, {
        pendingTxHashes: new Set(),
        now: Date.now(),
        resolveContactAvatar,
      }),
      ...transformDeposits(visibleDeposits, resolveContactAvatar, resolveWalletLabel),
      ...transformWithdrawals(withdrawals, resolveContactAvatar),
    ],
    [
      transactions,
      visibleDeposits,
      withdrawals,
      resolveTag,
      resolveContactAvatar,
      resolveWalletLabel,
    ],
  )

  // Partition the merged feed into the two Home tabs. The "Pending" tab
  // surfaces every unsettled item — pending P2P transfers, deposits, withdrawals and unclaimed paylinks.
  // The "Transactions" tab surfaces settled rows only, with the pending ids excluded so a pending tx never double-shows in both tabs.
  // `terminalFlashTick` keeps the dep array honest across the in-flight transformer's ~1.5s terminal-flash window.
  const homeFeedSplit = useMemo(() => {
    const now = Date.now()
    return splitHomeTransactions(
      mergedTransactions,
      transformInFlightDeposits(visibleDeposits, now, undefined, resolveWalletLabel),
      transformInFlightWithdrawals(withdrawals, now),
    )
  }, [mergedTransactions, visibleDeposits, withdrawals, terminalFlashTick, resolveWalletLabel])

  const homeTransactionsJson = useMemo(() => JSON.stringify(homeFeedSplit.settled), [homeFeedSplit])

  const paymentRequests = usePaymentRequests()
  // Minute tick so a request crossing `expiresAt` drops out of the rows/card
  // without a storage change to trigger a recompute.
  const nowTick = useMinuteTick()

  const requestRows = useMemo(
    () => transformPaymentRequests(paymentRequests.requests, { now: nowTick }),
    [paymentRequests.requests, nowTick],
  )

  const pendingTransactionsJson = useMemo(
    () =>
      JSON.stringify(
        [...requestRows, ...homeFeedSplit.pending].sort((a, b) => b.timestampMs - a.timestampMs),
      ),
    [requestRows, homeFeedSplit],
  )

  // Newest pending, non-expired incoming request for the Home hero card
  // (frame 7645-4203). `null` hides the card entirely.
  const latestRequestJson = useMemo(() => {
    const newest = paymentRequests.requests
      .filter(
        (r) =>
          r.direction === "incoming" &&
          r.status === "pending" &&
          (r.expiresAt == null || r.expiresAt > nowTick),
      )
      .sort((a, b) => b.createdAt - a.createdAt)[0]
    if (!newest) return null
    return JSON.stringify({
      id: newest.id,
      tag: newest.contactTag,
      timestampMs: newest.createdAt,
      // No digit grouping — matches the feed-row formatters (requestRows.usd, txDetail.formatCurrency).
      amountFormatted: `-$${newest.amount.toFixed(2)}`,
      avatarColorHex: avatarColorsForTag(newest.contactTag),
    })
  }, [paymentRequests.requests, nowTick])

  const userHandle = useMemo(() => (userTag ? `@${userTag}.zk.money` : "@"), [userTag])
  const userName = useMemo(() => (userTag ? userTag : "you"), [userTag])
  const balanceAmount = useMemo(() => {
    const parsed = parseFloat(totalBalanceUsd)
    if (!Number.isFinite(parsed)) return "$0.00"
    return `$${parsed.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`
  }, [totalBalanceUsd])

  const userHasFunded = useMemo(
    () => l2UsdcBalance > 0 || mergedTransactions.length > 0,
    [l2UsdcBalance, mergedTransactions.length],
  )

  const { startRefund } = useRefundFlow()
  const requestResult = useRequestResult()

  const findFeedRow = useCallback(
    (id: string) => mergedTransactions.find((t) => t.id === id),
    [mergedTransactions],
  )
  const { onTransactionAction, onRequestCardAction } = useRequestRowActions({
    userTag: userTag ?? "",
    findRow: findFeedRow,
    startRefund,
  })

  // ─── Top-overlay coordinator ────────────────────────────────────────────

  const [topOverlay, dispatchTopOverlay] = useReducer(topOverlayReducer, initialTopOverlay)

  // Single-writer tab-bar sync — hide the tab bar whenever a full-screen
  // overlay or sheet is presented over the Home dashboard. Notifications
  // is intentionally excluded: the user can still navigate elsewhere while
  // reading their notifications. The withdraw flow (mounted on this tab and
  // reached cross-tab from the Send landing) reports its visibility via
  // `WithdrawFlowNative.onActiveChange` → `withdrawFlowActive`, so it routes
  // through this single writer too (it must NOT call setTabBarHidden itself —
  // a second writer would race this effect and leave the bar showing).
  useEffect(() => {
    const shouldHide =
      connectWalletVisible ||
      depositFlow.depositFlowVisible ||
      withdrawFlowActive ||
      topOverlay.active === "qr" ||
      topOverlay.active === "qrScanner" ||
      topOverlay.active === "story" ||
      topOverlay.active === "txDetail" ||
      requestResult.active !== null
    setTabBarHidden(shouldHide)
    return () => setTabBarHidden(false)
  }, [
    connectWalletVisible,
    depositFlow.depositFlowVisible,
    withdrawFlowActive,
    topOverlay.active,
    requestResult.active,
    setTabBarHidden,
  ])

  const {
    notificationsJson,
    hasUnreadNotifications,
    handleNotificationTap,
    handleNotificationRowTap,
    handleMarkAsRead,
  } = useHomeAppNotifications({
    visibleDeposits,
    withdrawals,
    transactions,
    openNotificationsOverlay: () => dispatchTopOverlay({ type: "SHOW", overlay: "notifications" }),
    openTxDetail: (detail) => dispatchTopOverlay({ type: "TX_DETAIL_SELECT", tx: detail }),
  })

  const handleScanTap = useCallback(() => {
    dispatchTopOverlay({ type: "SHOW", overlay: "qrScanner" })
  }, [])

  // ─── Pull-to-refresh ─────────────────────────────────────────────────────
  // `isRefreshing` drives the balance-text shimmer (and the pull-to-
  // refresh anchor's "already loading" guard) via the `NativeHomeView`
  // prop bridge. We track three signals:
  //
  // - `coldStartBalanceSettled`: false from mount until the cold-start
  //   fetch completes. Keeps the shimmer on from the very first frame
  //   so the user never sees an un-shimmered "$0.00" placeholder.
  // - `pullInFlight`: true while our handler is awaiting `loadAssets`.
  // - `assetsLoading`: the context's global load flag, true while *any*
  //   `loadAssets` call (ours OR a background listener like
  //   `onIncomingTransfer`) is fetching balances.
  //
  // Bound to `!coldStartBalanceSettled || pullInFlight || assetsLoading`
  // so the shimmer stays on until every concurrent load settles —
  // important because we intentionally do NOT pass
  // `bypassLoadingCheck: true`: forcing a concurrent simulation against
  // the PXE while a background load is running yields malformed
  // JSON-RPC error responses ("Cannot read property 'message' of
  // undefined") and clobbers `assets` to `[]` via `getAssets`'s catch
  // block.
  const [pullInFlight, setPullInFlight] = useState(false)
  const isRefreshing = !coldStartBalanceSettled || pullInFlight || assetsLoading

  const handleRefresh = useCallback(async () => {
    if (pullInFlight) return
    setPullInFlight(true)
    try {
      // Advance the receive pipeline first (XMTP receiver cycle + pending-hint
      // flush) so a just-received transfer is ingested before we read balances
      // — otherwise the swipe only re-simulates `balance_of_private` against a
      // PXE that hasn't ingested the note yet and shows no change. Sequenced
      // strictly before `loadAssets`: concurrent PXE simulations corrupt
      // JSON-RPC responses (see the loading-gate note above).
      await runReceiveCatchUp()

      const usdcAddr = await ContractService.getInstance().getContractAddress("assertedToken")
      if (usdcAddr) {
        await loadAssets({
          tokensToUpdateBalance: [
            {
              address: usdcAddr.toString(),
              symbol: "USDC",
              decimals: 6,
              name: "USDC",
            },
          ],
        })
      }
    } catch (err) {
      console.warn("[Home] pull-to-refresh failed:", err)
    } finally {
      setPullInFlight(false)
    }
  }, [pullInFlight, loadAssets])

  const handleAvatarTap = useCallback(() => {
    router.navigate("/profile")
  }, [router])

  const handleReceiveTap = useCallback(() => {
    router.navigate("/(tabs)/receive")
  }, [router])

  const handleStubbedTap = useCallback((label: string) => {
    console.warn(`[stubbed] ${label}`)
  }, [])

  const handleHomeTransactionTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id
      if (paymentRequests.findById(id)) return // request rows act via their buttons only
      const deposit = visibleDeposits.find(
        (d) => d.depositAddress.toLowerCase() === id.toLowerCase(),
      )
      if (deposit) {
        const dto = buildBridgeTxDetailDTO({ kind: "deposit", record: deposit })
        dispatchTopOverlay({
          type: "TX_DETAIL_SELECT",
          tx: enrichTxDetailWithContact(
            dto,
            deposit.fundingFromAddress ?? deposit.walletAddress,
            contactsDirectoryForTx,
          ),
        })
        return
      }
      const withdrawal = withdrawals.find((w) => (w.l2TxHash ?? w.localId) === id)
      if (withdrawal) {
        const dto = buildBridgeTxDetailDTO({ kind: "withdrawal", record: withdrawal })
        dispatchTopOverlay({
          type: "TX_DETAIL_SELECT",
          tx: enrichTxDetailWithContact(dto, withdrawal.recipient, contactsDirectoryForTx),
        })
        return
      }
      const tx = mergedTransactions.find((t) => t.id === id)
      if (!tx) return
      const dto = buildTxDetailDTO(tx)
      dispatchTopOverlay({
        type: "TX_DETAIL_SELECT",
        tx: enrichTxDetailWithContact(dto, undefined, contactsDirectoryForTx),
      })
    },
    [
      mergedTransactions,
      visibleDeposits,
      withdrawals,
      contactsDirectoryForTx,
      paymentRequests.findById,
    ],
  )

  const handleBridgeBubbleTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id
      const deposit = visibleDeposits.find(
        (d) => d.depositAddress.toLowerCase() === id.toLowerCase(),
      )
      if (deposit) {
        const dto = buildBridgeTxDetailDTO({ kind: "deposit", record: deposit })
        dispatchTopOverlay({
          type: "TX_DETAIL_SELECT",
          tx: enrichTxDetailWithContact(
            dto,
            deposit.fundingFromAddress ?? deposit.walletAddress,
            contactsDirectoryForTx,
          ),
        })
        return
      }
      const withdrawal = withdrawals.find((w) => (w.l2TxHash ?? w.localId) === id)
      if (withdrawal) {
        const dto = buildBridgeTxDetailDTO({ kind: "withdrawal", record: withdrawal })
        dispatchTopOverlay({
          type: "TX_DETAIL_SELECT",
          tx: enrichTxDetailWithContact(dto, withdrawal.recipient, contactsDirectoryForTx),
        })
      }
    },
    [visibleDeposits, withdrawals, contactsDirectoryForTx],
  )

  // Fires when the user taps the contact-identity hero in the tx-detail
  // sheet. Closes the overlay and navigates to the payments tab with
  // `?openContactId=<id>`; the payments handler resolves the contact via
  // `contactsDirectory.lookup` and opens its chat. Works for both L2
  // contacts (transfer rows) and L1 wallet contacts (deposit/withdrawal
  // rows) — `lookup(idOrTag)` matches on either side.
  const handleTxDetailShowContact = useCallback(() => {
    const contactId = topOverlay.selectedTx?.contact?.id
    dispatchTopOverlay({ type: "HIDE" })
    if (!contactId) return
    router.navigate({ pathname: "/(tabs)/payments", params: { openContactId: contactId } })
  }, [topOverlay.selectedTx, router])

  const handleSeeAllTap = useCallback(() => {
    router.navigate("/activity")
  }, [router])

  const handleTopOverlayClose = useCallback(() => {
    dispatchTopOverlay({ type: "HIDE" })
  }, [])

  const handleOpenExplorer = useCallback((event: { nativeEvent: { url: string } }) => {
    void Linking.openURL(event.nativeEvent.url).catch((err) => {
      console.warn("[Home] open explorer failed:", err)
    })
  }, [])

  // Copy/share the `https://paylink.zk.money/claim#…` universal link.
  const handlePaylinkCopy = useCallback(async () => {
    const url = topOverlay.selectedTx?.paylink?.claimURL
    if (!url) return
    await setSecureClipboardString(deeplinkPaylinkUrl(url))
  }, [topOverlay.selectedTx])

  const handlePaylinkShare = useCallback(async () => {
    const url = topOverlay.selectedTx?.paylink?.claimURL
    if (!url) return
    await Share.share({ message: url })
  }, [topOverlay.selectedTx])

  // Keep tx-detail behind the confirm sheet; close only when refund is confirmed.
  const handleRefund = useCallback(() => {
    const url = topOverlay.selectedTx?.paylink?.claimURL
    const amount = topOverlay.selectedTx?.amountFormatted ?? ""
    if (!url) return
    startRefund(url, amount, { onConfirmed: handleTopOverlayClose })
  }, [topOverlay.selectedTx, handleTopOverlayClose, startRefund])

  const handleStoryComplete = useCallback(() => {
    dispatchTopOverlay({ type: "STORY_COMPLETE" })
  }, [])

  // Re-derive the open detail-sheet DTO on every render so status writebacks
  // (Pending → Successful, L2 confirmed → Proven, etc.) flip the sheet live
  // without the user having to close and reopen it.
  //
  // Two re-derivation paths, keyed off `selectedTx.kind`:
  //
  // - Bridge rows (deposit/withdrawal): look the record back up in
  //   `visibleDeposits`/`withdrawals` and rebuild via `buildBridgeTxDetailDTO`
  //   so alpha's bridge-specific fields (`infoRows`, `steps`, `bottomAction`,
  //   `explorerUrl`, phase-driven `state.progress` + `timeRemaining`) survive
  //   the re-derive. Routing a bridge row through `buildTxDetailDTO` below
  //   would silently strip those fields and the sheet would render the
  //   token/faucet default (Created on + Transaction ID only).
  //
  // - Token/faucet transfer rows: match by operationId / queueId / id (see
  //   activity.tsx for the rationale). If the row has dropped out of
  //   `mergedTransactions` entirely (terminal + evicted), keep the frozen
  //   snapshot so the sheet doesn't go blank.
  const liveSelectedTx = useMemo(() => {
    const sel = topOverlay.selectedTx
    if (!sel) return null
    // The re-derive rebuilds the DTO from the underlying record so the
    // sheet's phase/state stays live as the bridge advances. Each rebuild
    // must re-apply the contact enrichment too — otherwise the
    // `contact` + `heroSubtitleOverride` fields set in the original
    // `handleHomeTransactionTap` / `handleBridgeBubbleTap` get
    // wiped on the first re-render and the SwiftUI hero falls back to the
    // arrow icon.
    if (sel.kind === "deposit") {
      const d = visibleDeposits.find(
        (record) => record.depositAddress.toLowerCase() === sel.id.toLowerCase(),
      )
      if (!d) return sel
      return enrichTxDetailWithContact(
        buildBridgeTxDetailDTO({ kind: "deposit", record: d }),
        d.fundingFromAddress ?? d.walletAddress,
        contactsDirectoryForTx,
      )
    }
    if (sel.kind === "withdrawal") {
      const w = withdrawals.find((record) => (record.l2TxHash ?? record.localId) === sel.id)
      if (!w) return sel
      return enrichTxDetailWithContact(
        buildBridgeTxDetailDTO({ kind: "withdrawal", record: w }),
        w.recipient,
        contactsDirectoryForTx,
      )
    }
    const live = mergedTransactions.find((t) => {
      if (sel.operationId && t.operationId === sel.operationId) return true
      if (sel.queueId && t.queueId === sel.queueId) return true
      if (sel.id && t.id === sel.id) return true
      return false
    })
    if (!live) return sel
    return enrichTxDetailWithContact(buildTxDetailDTO(live), undefined, contactsDirectoryForTx)
  }, [
    topOverlay.selectedTx,
    mergedTransactions,
    visibleDeposits,
    withdrawals,
    contactsDirectoryForTx,
  ])

  const selectedTxJson = useMemo(
    () => (liveSelectedTx ? JSON.stringify(liveSelectedTx) : ""),
    [liveSelectedTx],
  )

  // ─── Wallet-mode contact thread (post-deposit landing) ───────────────────
  //
  // Builds a SelectedContact for the (provider, address) pair the deposit flow
  // is currently focused on, then renders the same NativeContactDetailView the
  // Payments tab uses for an L2 contact thread.
  const walletThreadContact = useMemo<SelectedContact | null>(() => {
    const { walletAddressFull, walletProvider, walletName } = depositFlow.walletThreadIdentity
    if (!walletAddressFull) return null
    // A mint-funded deposit carries the zero address as its funder — read it as
    // "Faucet" (name + handle) instead of the "External Wallet" placeholder over
    // a truncated zero address.
    const isMint = isZeroAddress(walletAddressFull)
    // Prefer the saved L1 contact label (resolved by address) over the
    // deposit-derived walletName / "External Wallet" placeholder
    // Unknown wallets keep the deposit name.
    const label = isMint ? "Faucet" : (resolveWalletLabel(walletAddressFull) ?? walletName)
    return {
      id: `l1:${walletProvider ?? "unknown"}:${walletAddressFull.toLowerCase()}`,
      name: label,
      tag: isMint ? "Faucet" : walletAddressFull,
      address: walletAddressFull,
      addressKind: "ethereum-l1",
      provenance: "deposit-attested",
    } satisfies SelectedContact
  }, [depositFlow.walletThreadIdentity, resolveWalletLabel])

  const walletThreadContactPayloadJson = useMemo(() => {
    if (!walletThreadContact) return ""
    const payload: NativeContactPayload = {
      id: walletThreadContact.id,
      name: walletThreadContact.name,
      tag: walletThreadContact.address ?? walletThreadContact.tag,
      address: walletThreadContact.address,
      addressKind: walletThreadContact.addressKind,
      provenance: walletThreadContact.provenance,
      avatarColorHex: avatarColorsForTag(walletThreadContact.id),
    }
    return JSON.stringify(payload)
  }, [walletThreadContact])

  const walletThreadMessagesJson = useMemo(
    () =>
      JSON.stringify(
        buildChatMessages(walletThreadContact, {
          bridge: { deposits, withdrawals },
          paylinks: [],
        }),
      ),
    [walletThreadContact, deposits, withdrawals],
  )

  // ─── Tap handlers ────────────────────────────────────────────────────────

  const handleAddFundsTap = useCallback(() => {
    setSheetVisible(true)
  }, [setSheetVisible])

  const handleSendFundsTap = useCallback(() => {
    router.navigate("/(tabs)/payments")
  }, [router])

  // ─── QR props ────────────────────────────────────────────────────────────

  // Showing the receive QR mints a FRESH single-use handshake
  // link (`{tag}.zk.money/connect#<handle>.<key>`) via `useQRHandshakeShare`: it
  // uploads ciphertext to paylinkStorage, records the deletion key locally,
  // and returns the link once the upload completes. Until then we show a
  // spinner (the native QR view needs the server-assigned handle to render);
  // on failure we show retry copy. See `src/hooks/useQRHandshakeShare.ts`.
  const handshakeQr = useQRHandshakeShare({
    visible: topOverlay.active === "qr",
    name: userTag || undefined,
    l2Address: obsidionAccount?.getAddress().toString(),
  })
  const qrDisplayLabel = useMemo(
    () => (handshakeQr.payload ? qrPayloadDisplayLabel(handshakeQr.payload) : ""),
    [handshakeQr.payload],
  )

  const handleQrShare = useCallback(async () => {
    if (!handshakeQr.payload) return
    try {
      await Share.share({ message: handshakeQr.payload })
    } catch (error) {
      console.warn("[Home] qr-share failed", error)
    }
  }, [handshakeQr.payload])

  const handleQrCopy = useCallback(async () => {
    if (!handshakeQr.payload) return
    try {
      await Clipboard.setStringAsync(handshakeQr.payload)
    } catch (error) {
      console.warn("[Home] qr-copy failed", error)
    }
  }, [handshakeQr.payload])

  /**
   * Handle a payload from either the QR display's scan button or the
   * standalone scanner. `useQRHandshakeScan` is the single owner of the scan: it
   * tries the encrypted-connect handshake (`/connect#…`) FIRST and only falls back
   * to the legacy bare-tag `openTag` handoff (add-contact + open-chat on the
   * payments tab) when the payload isn't a handshake link — so a `/connect#…`
   * scan never also fires the bare-tag add path.
   *
   * For a handshake link we fetch + decrypt the connect, add the sharer, fire a
   * connect-back, and navigate to their chat (`openContactId`). The connect
   * fetch + decrypt + add block before navigation; only the connect-back is
   * fire-and-forget. Self-scans and foreign / unparseable codes are ignored.
   * Deep-link handling (opening these URLs from outside the app) is
   * intentionally not implemented yet.
   */
  const qrHandshake = useQRHandshakeScan({
    ownTag: userTag || undefined,
    ownL2Address: obsidionAccount?.getAddress().toString(),
    onError: (message) => Alert.alert("Couldn't add contact", message),
  })

  const handleScannedQrPayload = useCallback(
    (payload: string) => {
      console.log("[Home] qr-scan result:", payload)
      handleTopOverlayClose()
      void qrHandshake.scan(payload).catch((err) => {
        console.warn("[Home] qr-scan failed", err)
      })
    },
    [handleTopOverlayClose, qrHandshake],
  )

  return (
    <View style={styles.container}>
      <NativeHomeView
        style={[StyleSheet.absoluteFill, { zIndex: 0 }]}
        userName={userName}
        userHandle={userHandle}
        balanceAmount={balanceAmount}
        userHasFunded={userHasFunded}
        hasUnviewedStory={topOverlay.hasUnviewedStory}
        hasUnreadNotifications={hasUnreadNotifications}
        showInviteCard={false /* invite/referral cards hidden for this version */}
        transactions={homeTransactionsJson}
        pendingTransactions={pendingTransactionsJson}
        onScanTap={handleScanTap}
        onNotificationTap={handleNotificationTap}
        onAvatarTap={handleAvatarTap}
        onDepositTap={handleAddFundsTap}
        onSendTap={handleSendFundsTap}
        onReceiveTap={handleReceiveTap}
        onInviteTap={() => handleStubbedTap("invite")}
        onBalanceErrorClose={() => handleStubbedTap("balance-error close")}
        onBalanceErrorReport={() => handleStubbedTap("balance-error report")}
        onTransactionTap={handleHomeTransactionTap}
        onTransactionAction={onTransactionAction}
        onSeeAllTap={handleSeeAllTap}
        isRefreshing={isRefreshing}
        isInitialLoad={!coldStartBalanceSettled}
        onRefresh={handleRefresh}
        latestRequest={latestRequestJson}
        onRequestCardAction={onRequestCardAction}
      />

      <NativeConnectWalletView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={connectWalletVisible ? "auto" : "none"}
        visible={connectWalletVisible}
        {...depositFlow.connectWalletProps}
      />

      <NativeWalletDetailView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={
          depositFlow.depositFlowVisible && depositFlow.depositStep === "detail" ? "auto" : "none"
        }
        visible={depositFlow.depositFlowVisible && depositFlow.depositStep === "detail"}
        {...depositFlow.walletDetailProps}
      />

      <NativeContactDetailView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={
          depositFlow.depositFlowVisible && depositFlow.depositStep === "history" ? "auto" : "none"
        }
        visible={depositFlow.depositFlowVisible && depositFlow.depositStep === "history"}
        contact={walletThreadContactPayloadJson}
        messages={walletThreadMessagesJson}
        currentUserName={userName}
        currentUserHandle={userHandle}
        onBack={depositFlow.handleDepositBack}
        onDeposit={() => {
          void depositFlow.handleDepositAgain()
        }}
        onWithdraw={() => {
          const { walletAddressFull, walletName } = depositFlow.walletThreadIdentity
          if (!walletAddressFull) return
          withdrawRef.current?.openForLinkedWallet({
            address: walletAddressFull,
            // Pre-fill the withdraw form with the saved label when known, so the
            // alias matches what's shown in the thread (not "External Wallet").
            alias: resolveWalletLabel(walletAddressFull) ?? walletName,
          })
        }}
        onBridgeTxTap={handleBridgeBubbleTap}
        onDeleteContact={async () => {
          const { walletAddressFull, walletProvider } = depositFlow.walletThreadIdentity
          if (!walletAddressFull) return
          try {
            await ContactStorage.get().removeEntry({
              address: walletAddressFull,
              addressKind: "ethereum-l1",
              provider: walletProvider,
            })
            await refreshContacts()
          } catch (err) {
            console.warn("[home] delete linked-wallet contact failed", err)
          } finally {
            depositFlow.handleDepositBack()
          }
        }}
      />

      <NativeManualTransferView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={
          depositFlow.depositFlowVisible && depositFlow.depositStep === "manual" ? "auto" : "none"
        }
        visible={depositFlow.depositFlowVisible && depositFlow.depositStep === "manual"}
        {...depositFlow.manualTransferProps}
      />

      <WithdrawFlowNative
        ref={withdrawRef}
        balance={l2UsdcBalance}
        recentWallets={recentWithdrawWallets}
        currentUserName={userName}
        currentUserHandle={userHandle}
        onActiveChange={setWithdrawFlowActive}
      />

      {/* V2 top-overlays */}
      {topOverlay.active === "notifications" && (
        <NativeNotificationsView
          style={[StyleSheet.absoluteFill, { zIndex: 99 }]}
          visible
          notifications={notificationsJson}
          onBack={handleTopOverlayClose}
          onSettings={() => handleStubbedTap("notification-settings")}
          onMarkAsRead={handleMarkAsRead}
          onNotificationTap={handleNotificationRowTap}
        />
      )}

      {topOverlay.active === "qr" && handshakeQr.status === "ready" && handshakeQr.payload && (
        <NativeQRView
          style={[StyleSheet.absoluteFill, { zIndex: 99 }]}
          visible
          payload={handshakeQr.payload}
          displayLabel={qrDisplayLabel}
          onBack={handleTopOverlayClose}
          onShare={handleQrShare}
          onCopy={handleQrCopy}
          onScanResult={(e) => handleScannedQrPayload(e.nativeEvent.payload)}
        />
      )}

      {/* Upload-pending / failure overlay: the native QR view needs a
          server-assigned handle to render, so until the connect upload
          completes we show a spinner; on failure, retry copy. Stays
          dismissable mid-upload (tap Back). */}
      {topOverlay.active === "qr" && handshakeQr.status !== "ready" && (
        <View style={[StyleSheet.absoluteFill, styles.qrPlaceholder, { zIndex: 99 }]}>
          <TouchableOpacity
            style={styles.qrPlaceholderBack}
            onPress={handleTopOverlayClose}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          >
            <Text style={styles.qrPlaceholderBackText}>Back</Text>
          </TouchableOpacity>
          {handshakeQr.status === "error" ? (
            <>
              <Text style={styles.qrPlaceholderError}>
                {handshakeQr.error ?? "Couldn't generate code — check your connection"}
              </Text>
              <TouchableOpacity style={styles.qrRetryButton} onPress={handshakeQr.retry}>
                <Text style={styles.qrRetryText}>Try again</Text>
              </TouchableOpacity>
            </>
          ) : (
            <ActivityIndicator size="large" color="#FFFFFF" />
          )}
        </View>
      )}

      {topOverlay.active === "qrScanner" && (
        <NativeQRScannerView
          style={[StyleSheet.absoluteFill, { zIndex: 99 }]}
          onClose={handleTopOverlayClose}
          onScanResult={(e) => handleScannedQrPayload(e.nativeEvent.payload)}
        />
      )}

      {topOverlay.active === "story" && (
        <NativeStoryView
          style={[StyleSheet.absoluteFill, { zIndex: 99 }]}
          isActive
          onExit={handleTopOverlayClose}
          onComplete={handleStoryComplete}
        />
      )}

      {topOverlay.active === "txDetail" && topOverlay.selectedTx && (
        <NativeTxDetailView
          style={[StyleSheet.absoluteFill, { zIndex: 99 }]}
          detail={selectedTxJson}
          onClose={handleTopOverlayClose}
          onOpenExplorer={handleOpenExplorer}
          onCopyLink={handlePaylinkCopy}
          onShareLink={handlePaylinkShare}
          onRefund={handleRefund}
          onShowContact={handleTxDetailShowContact}
        />
      )}

      <RefundProgressOverlay />

      {requestResult.active && (
        <NativeRequestResultSheetView
          key={requestResult.active.nonce}
          style={[StyleSheet.absoluteFill, { zIndex: 40 }]}
          visible
          title={requestResult.active.title}
          variant={requestResult.active.variant}
          onFinished={requestResult.dismiss}
        />
      )}
    </View>
  )
}

function buildTxDetailDTO(tx: NativeHomeTransactionDTO): NativeTxDetailDTO {
  const kindMap: Record<NativeHomeTransactionDTO["kind"], NativeTxDetailDTO["kind"]> = {
    deposit: "deposit",
    withdraw: "withdrawal",
    sent: "transferSent",
    // outgoingLink rows with a populated `paylink` carrier render the
    // share sheet (kind === "paylink"); rows missing the carrier (legacy
    // data) fall back to the generic transferSent layout.
    outgoingLink: "transferSent",
    outgoingRequest: "transferSent",
    received: "transferReceived",
    incomingRequest: "transferReceived",
  }
  const isPaylinkShare = tx.kind === "outgoingLink" && tx.paylink !== undefined
  // Mirror activity.tsx's `buildTxDetailDTO` so the home detail sheet's
  // status pill reads the same source of truth. Reading `tx.pending` in
  // isolation collapses every non-pending state to "completed" and
  // misreports failed/cancelled/replaced rows as "Successful" — see the
  // home-vs-activity divergence on paylinks.
  const isTerminal =
    tx.highLevelStatus === "successful" ||
    tx.highLevelStatus === "failed" ||
    tx.highLevelStatus === "cancelled" ||
    tx.highLevelStatus === "replaced"
  const showAsPending = tx.highLevelStatus ? tx.highLevelStatus === "pending" : tx.pending
  return {
    id: tx.id,
    kind: isPaylinkShare ? "paylink" : kindMap[tx.kind],
    counterparty: tx.counterparty,
    amountFormatted: tx.amountFormatted,
    createdOn: new Date(tx.timestampMs).toLocaleString(),
    transactionId: showAsPending ? "Pending" : tx.id.slice(0, 12),
    state: showAsPending
      ? { kind: "pending", progress: 0.3, timeRemaining: "3 minutes remaining..." }
      : isTerminal && tx.highLevelStatus === "cancelled"
        ? { kind: "cancelled" }
        : isTerminal && tx.highLevelStatus === "replaced"
          ? { kind: "replaced" }
          : { kind: "completed" },
    steps: [],
    highLevelStatus: tx.highLevelStatus,
    paylink: tx.paylink,
    // "Cancel link" CTA held — see activity.tsx's buildTxDetailDTO +
    // PaylinkRefundController.tsx. The escrow only allows reclaim post-expiry,
    // so the refund wiring stays dormant and the modal is view-only.
  }
}

// ─── Root ────────────────────────────────────────────────────────────────────

export default function HomeTab() {
  const { accountExists, obsidionAccount } = useAccountContext()
  const router = useRouter()

  useEffect(() => {
    if (accountExists === false) {
      router.replace("/onboarding")
    }
  }, [accountExists, router])

  if (accountExists !== true || !obsidionAccount) {
    return null
  }

  return <HomeWithAccount />
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#070908",
  },
  resetButton: {
    position: "absolute",
    top: 60,
    alignSelf: "center",
    paddingHorizontal: 10,
    paddingVertical: 4,
    zIndex: 100,
  },
  resetText: {
    color: "rgba(255,255,255,0.4)",
    fontSize: 12,
  },
  qrPlaceholder: {
    backgroundColor: "#070908",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
  },
  qrPlaceholderBack: {
    position: "absolute",
    top: 60,
    left: 20,
  },
  qrPlaceholderBackText: {
    color: "rgba(255,255,255,0.7)",
    fontSize: 16,
  },
  qrPlaceholderError: {
    color: "rgba(255,255,255,0.85)",
    fontSize: 15,
    textAlign: "center",
    marginBottom: 20,
  },
  qrRetryButton: {
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  qrRetryText: {
    color: "#FFFFFF",
    fontSize: 16,
    fontWeight: "600",
  },
})
