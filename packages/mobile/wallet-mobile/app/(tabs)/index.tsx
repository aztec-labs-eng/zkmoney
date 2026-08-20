import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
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
  type Contact,
  WithdrawalStorage,
  type WithdrawalRecord,
  requestLinkedSipaAddresses,
  withoutPaidLinkReceives,
  type PaymentRequest,
  type Transaction,
  type TxContactDirectory,
} from "@obsidion/front-core"
import { ContractService } from "@obsidion/sdk"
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
import { l2ExplorerTxUrl } from "../../src/utils/explorer"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { WithdrawFlowNative, type WithdrawFlowHandle } from "../../src/components/WithdrawFlow"
import { deriveRecentWithdrawWallets } from "../../src/wallet/recentWithdrawWallets"
import { TOKEN_DECIMALS } from "../../src/wallet/config"
import { shareErrorReport } from "../../src/errors/shareErrorReport"

import { useSIPADepositFlow } from "../../src/hooks/useSIPADepositFlow"
import { useHomeAppNotifications } from "../../src/hooks/useHomeAppNotifications"
import { useContactsDirectory } from "../../src/hooks/useContactsDirectory"
import {
  transformSipaDeposits,
  transformTransactions,
  transformWithdrawals,
  useBridgeTerminalFlashTick,
} from "./activity"
import { asyncStorageAdapter } from "../../src/platform"
import { runReceiveCatchUp } from "../../src/backend/receiveCatchUp"
import { registerBridgeNotificationTargets } from "../../src/platform/notifications/bridgeNotificationTarget"
import {
  buildBridgeTxDetailDTO,
  enrichTxDetailWithContact,
  resolveContactByCounterparty,
} from "../../src/platform/bridge"
import { useUserProfile } from "../../src/profile/useUserProfile"
import { useRegistrationState } from "../../src/hooks/useRegistrationState"
import { useRegistrationBadgeTap } from "../../src/hooks/useRegistrationBadgeTap"
import { useRefundFlow } from "../../src/refund/useRefundFlow"
import { RefundProgressOverlay } from "../../src/refund/RefundProgressOverlay"
import { useRequestResult } from "../../src/requests/RequestResultProvider"
import { usePaymentRequests } from "../../src/hooks/usePaymentRequests"
import { useRequestRowActions } from "../../src/hooks/useRequestRowActions"
import { useMinuteTick } from "../../src/hooks/useMinuteTick"
import {
  paidLinkDetailFields,
  transformPaidLinkRows,
  transformPaymentRequests,
} from "../../src/utils/requestRows"
import { logger } from "@/utils/logger"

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

function HomeWithAccount() {
  const { obsidionAccount } = useAccountContext()
  const { rollupAddress } = useAztecContext()
  const { totalBalanceUsd } = useBalance()
  const { loadAssets, assetsLoading, tokenService } = useAssetContext()
  const { transactions } = useTransactions(obsidionAccount)
  const paymentRequests = usePaymentRequests()
  const nowTick = useMinuteTick()
  const {
    setSheetVisible,
    setTabBarHidden,
    setWithdrawFlowStartForLinkedWalletHandler,
    setWithdrawFlowStartHandler,
  } = useBottomSheet()
  const router = useRouter()

  // Cold-start balance fetch. The `useAsset` hook in front-core fires its
  // own `loadAssets` when `tokenService` is first created, but on a fresh
  // app load that call can land before `ContractService` has resolved the
  // token address from the registry. The resulting `initialTokens` ends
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
        const tokenAddr = await ContractService.getInstance().getContractAddress("assertedToken")
        if (!tokenAddr) return
        await loadAssets({
          tokensToUpdateBalance: [
            {
              address: tokenAddr.toString(),
              symbol: WALLET_TOKEN_SYMBOL,
              decimals: TOKEN_DECIMALS,
              name: WALLET_TOKEN_SYMBOL,
            },
          ],
        })
      } catch (err) {
        logger.warn("[Home] cold-start balance fetch failed:", err)
      } finally {
        setColdStartBalanceSettled(true)
      }
    })()
  }, [tokenService, loadAssets])

  const { currentWalletIdentity } = useUserProfile()
  const userTag = currentWalletIdentity.tag
  const registrationSnapshot = useRegistrationState(obsidionAccount?.getAddress().toString())
  const handleRegistrationBadgeTap = useRegistrationBadgeTap(registrationSnapshot)

  // ─── Deposit flow ────────────────────────────────────────────────────────

  const handleDepositComplete = useCallback(async () => {
    // Asset display metadata is handled inside the deposit flow; here we just
    // bump the wallet balance once the flow's done.
    const tokenAddr = await ContractService.getInstance().getContractAddress("assertedToken")
    if (tokenAddr) {
      loadAssets({
        bypassLoadingCheck: true,
        tokensToUpdateBalance: [
          {
            address: tokenAddr.toString(),
            symbol: WALLET_TOKEN_SYMBOL,
            decimals: TOKEN_DECIMALS,
            name: WALLET_TOKEN_SYMBOL,
          },
        ],
      })
    }
  }, [loadAssets])

  // SIPA is the ONLY deposit flow — the legacy CREATE2 stealth stack was
  // removed with the ens-gateway/bridge decommission.
  const depositFlow = useSIPADepositFlow({
    userTag,
    onDepositComplete: handleDepositComplete,
    enabled: true,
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
      setWithdrawFlowStartForLinkedWalletHandler(() => {})
    }
  }, [setWithdrawFlowStartForLinkedWalletHandler])

  useEffect(() => {
    setWithdrawFlowStartHandler(() => {
      withdrawRef.current?.openSendToL1()
    })
    return () => {
      setWithdrawFlowStartHandler(() => {})
    }
  }, [setWithdrawFlowStartHandler])

  const l2BoldBalance = useMemo(() => {
    const parsed = parseFloat(totalBalanceUsd)
    return Number.isFinite(parsed) ? parsed : 0
  }, [totalBalanceUsd])

  // Withdrawal records for the wallet-thread chat bubbles — a withdrawal to a
  // linked wallet shows in that wallet's thread as a "sent" bubble, mirroring
  // how deposits from it appear. Subscribes to the same WithdrawalStorage
  // singleton the tracker + activity feed use.
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>([])
  useEffect(() => {
    const store = WithdrawalStorage.get(asyncStorageAdapter)
    let cancelled = false
    setWithdrawals(store.list())
    void store.load().then(() => {
      if (!cancelled) setWithdrawals(store.list())
    })
    const unsubscribe = store.onListChanged((records) => {
      if (!cancelled) setWithdrawals(records)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  // ─── V2 Home props ──────────────────────────────────────────────────────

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
    refreshL1WalletContacts().catch(console.warn)
  }, [depositFlow.sipaRecords, refreshL1WalletContacts])

  // Saved-recipient writes from the withdraw flow (edit-form save / named form
  // submit) — refresh so the picker's "Recent" list updates immediately.
  const handleRecentWalletsChanged = useCallback(() => {
    refreshL1WalletContacts().catch(console.warn)
  }, [refreshL1WalletContacts])

  const terminalFlashTick = useBridgeTerminalFlashTick(depositFlow.sipaRecords)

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

  const sipaRows = useMemo(() => {
    const linkedSipas = requestLinkedSipaAddresses(paymentRequests.requests)
    return transformSipaDeposits(
      // Recoverable deposits keep their row — it carries the only recovery affordance.
      depositFlow.sipaRecords.filter(
        (record) =>
          record.phase === "recoverable" || !linkedSipas.has(record.sipaAddress.toLowerCase()),
      ),
      resolveContactAvatar,
    )
  }, [depositFlow.sipaRecords, resolveContactAvatar, paymentRequests.requests])

  const withdrawalRows = useMemo(
    () => transformWithdrawals(withdrawals, resolveContactAvatar),
    [withdrawals, resolveContactAvatar],
  )

  // Recent recipients for the withdraw quick-pick: L1 wallets funded from
  // (deposit-attested) plus saved L1 contacts. See deriveRecentWithdrawWallets.
  const recentWithdrawWallets = useMemo(
    () => deriveRecentWithdrawWallets(l1WalletContacts, depositFlow.sipaRecords),
    [l1WalletContacts, depositFlow.sipaRecords],
  )

  const mergedTransactions = useMemo<NativeHomeTransactionDTO[]>(
    () => [
      ...transformPaidLinkRows(paymentRequests.requests, depositFlow.sipaRecords, transactions),
      ...transformTransactions(
        withoutPaidLinkReceives(transactions, paymentRequests.requests),
        resolveTag,
        {
          pendingTxHashes: new Set(),
          now: Date.now(),
          resolveContactAvatar,
        },
      ),
      ...sipaRows,
      ...withdrawalRows,
    ],
    [
      transactions,
      sipaRows,
      withdrawalRows,
      resolveTag,
      resolveContactAvatar,
      paymentRequests.requests,
      depositFlow.sipaRecords,
    ],
  )

  const homeTransactionsJson = useMemo(
    () =>
      JSON.stringify(
        [...mergedTransactions].sort((a, b) => b.timestampMs - a.timestampMs).slice(0, 5),
      ),
    [mergedTransactions],
  )

  const requestRows = useMemo(
    () => transformPaymentRequests(paymentRequests.requests, { now: nowTick }),
    [paymentRequests.requests, nowTick],
  )

  const pendingTransactionsJson = useMemo(() => {
    // Pending payment requests plus in-flight bridge rows (SIPA deposits +
    // L2→L1 withdrawals) — same bridge rows as the Activity tab, pending only.
    const pendingTransactions = [...requestRows, ...sipaRows, ...withdrawalRows]
      .filter((row) => row.pending)
      .sort((a, b) => b.timestampMs - a.timestampMs)
    return JSON.stringify(pendingTransactions)
  }, [requestRows, sipaRows, withdrawalRows, terminalFlashTick])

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
    () => l2BoldBalance > 0 || mergedTransactions.length > 0,
    [l2BoldBalance, mergedTransactions.length],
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

      const tokenAddr = await ContractService.getInstance().getContractAddress("assertedToken")
      if (tokenAddr) {
        await loadAssets({
          tokensToUpdateBalance: [
            {
              address: tokenAddr.toString(),
              symbol: WALLET_TOKEN_SYMBOL,
              decimals: TOKEN_DECIMALS,
              name: WALLET_TOKEN_SYMBOL,
            },
          ],
        })
      }
    } catch (err) {
      logger.warn("[Home] pull-to-refresh failed:", err)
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
    logger.warn(`[stubbed] ${label}`)
  }, [])

  const handleHomeTransactionTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id
      const request = paymentRequests.findById(id)
      if (request) {
        if (request.kind === "link" && request.status === "fulfilled") {
          const row = mergedTransactions.find((t) => t.id === id)
          if (!row) return
          dispatchTopOverlay({
            type: "TX_DETAIL_SELECT",
            tx: buildPaidLinkDetailDTO(request, row, transactions, contactsDirectoryForTx),
          })
        }
        return
      }
      const sipaRecord = depositFlow.sipaRecords.find(
        (r) => r.sipaAddress.toLowerCase() === id.toLowerCase(),
      )
      if (sipaRecord) {
        const dto = buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: sipaRecord })
        dispatchTopOverlay({
          type: "TX_DETAIL_SELECT",
          tx: enrichTxDetailWithContact(dto, sipaRecord.walletAddress, contactsDirectoryForTx),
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
      depositFlow,
      withdrawals,
      contactsDirectoryForTx,
      paymentRequests.findById,
      transactions,
    ],
  )

  const handleBridgeBubbleTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id
      // SIPA rows (bubble id = the SIPA address) open the tracking sheet.
      // `recoverable` additionally offers the recoverERC20 exit first.
      const sipaRecord = depositFlow.sipaRecords.find(
        (r) => r.sipaAddress.toLowerCase() === id.toLowerCase(),
      )
      if (sipaRecord) {
        const openDetail = () => {
          const dto = buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: sipaRecord })
          dispatchTopOverlay({
            type: "TX_DETAIL_SELECT",
            tx: enrichTxDetailWithContact(dto, sipaRecord.walletAddress, contactsDirectoryForTx),
          })
        }
        if (sipaRecord.phase === "recoverable") {
          Alert.alert(
            "Deposit needs recovery",
            "This deposit can't be swept (it's at or below the protocol fee). Recover it back to your connected wallet?",
            [
              { text: "View details", onPress: openDetail },
              {
                text: "Recover",
                onPress: () => void depositFlow.recoverDeposit(sipaRecord),
              },
              { text: "Not now", style: "cancel" },
            ],
          )
          return
        }
        openDetail()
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
    },
    [contactsDirectoryForTx, depositFlow, withdrawals],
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
      logger.warn("[Home] open explorer failed:", err)
    })
  }, [])

  // Copy/share the `https://paylink.zk.money/claim#…` universal link.
  const handlePaylinkCopy = useCallback(async () => {
    const url = topOverlay.selectedTx?.paylink?.claimURL
    if (!url) return
    await setSecureClipboardString(url)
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
  // - Bridge rows (SIPA deposits — DTO kind "deposit", id = the SIPA
  //   address): look the record back up and rebuild via
  //   `buildBridgeTxDetailDTO` so the bridge-specific fields (`infoRows`,
  //   `steps`, `bottomAction`, `explorerUrl`, phase-driven `state.progress`
  //   + `timeRemaining`) survive the re-derive. Routing a bridge row through
  //   `buildTxDetailDTO` below would silently strip those fields and the
  //   sheet would render the token/faucet default.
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
      const record = depositFlow.sipaRecords.find(
        (r) => r.sipaAddress.toLowerCase() === sel.id.toLowerCase(),
      )
      if (!record) return sel
      return enrichTxDetailWithContact(
        buildBridgeTxDetailDTO({ kind: "sipaDeposit", record }),
        record.walletAddress,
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
    if (sel.kind === "paidRequestLink") {
      const request = paymentRequests.findById(sel.id)
      const live = mergedTransactions.find((t) => t.id === sel.id)
      if (!request || !live) return sel
      return buildPaidLinkDetailDTO(request, live, transactions, contactsDirectoryForTx)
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
    depositFlow.sipaRecords,
    withdrawals,
    contactsDirectoryForTx,
    paymentRequests.findById,
    transactions,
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
    return {
      id: `l1:${walletProvider ?? "unknown"}:${walletAddressFull.toLowerCase()}`,
      name: walletName,
      tag: walletAddressFull,
      address: walletAddressFull,
      addressKind: "ethereum-l1",
      provenance: "deposit-attested",
    } satisfies SelectedContact
  }, [depositFlow.walletThreadIdentity])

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
          bridge: { sipaDeposits: depositFlow.sipaRecords, withdrawals },
          paylinks: [],
        }),
      ),
    [walletThreadContact, depositFlow.sipaRecords, withdrawals],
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
      logger.warn("[Home] qr-share failed", error)
    }
  }, [handshakeQr.payload])

  const handleQrCopy = useCallback(async () => {
    if (!handshakeQr.payload) return
    try {
      await setSecureClipboardString(handshakeQr.payload)
    } catch (error) {
      logger.warn("[Home] qr-copy failed", error)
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
      logger.log("[Home] qr-scan result:", payload)
      handleTopOverlayClose()
      void qrHandshake.scan(payload).catch((err) => {
        logger.warn("[Home] qr-scan failed", err)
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
        registrationState={registrationSnapshot.state}
        onRegistrationBadgeTap={handleRegistrationBadgeTap}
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
        onBalanceErrorReport={() =>
          void shareErrorReport({
            title: "Balance load failed",
            message: "HomeBalanceErrorTab report",
            context: "home:balance",
          })
        }
        onTransactionTap={handleHomeTransactionTap}
        onTransactionAction={onTransactionAction}
        onSeeAllTap={handleSeeAllTap}
        isRefreshing={isRefreshing}
        isPullRefreshing={pullInFlight}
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
            alias: walletName,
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
            logger.warn("[home] delete linked-wallet contact failed", err)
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
        balance={l2BoldBalance}
        currentUserName={userName}
        currentUserHandle={userHandle}
        recentWallets={recentWithdrawWallets}
        onActiveChange={setWithdrawFlowActive}
        onRecentWalletsChanged={handleRecentWalletsChanged}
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
    // Every row through this builder is an L2 tx (bridge rows route through
    // `buildBridgeTxDetailDTO`), so the Transaction ID row links to Aztec Scan.
    // Rows without a real hash (requests, pre-submit synths) get no link.
    explorerUrl: tx.txHash ? l2ExplorerTxUrl(tx.txHash) : undefined,
    highLevelStatus: tx.highLevelStatus,
    paylink: tx.paylink,
    // "Cancel link" CTA held — see activity.tsx's buildTxDetailDTO +
    // PaylinkRefundController.tsx. The escrow only allows reclaim post-expiry,
    // so the refund wiring stays dormant and the modal is view-only.
  }
}

/** Detail DTO for a fulfilled request-link row: base DTO + "Paid by" identity, contact-enriched. */
function buildPaidLinkDetailDTO(
  request: PaymentRequest,
  row: NativeHomeTransactionDTO,
  transactions: Transaction[],
  directory: TxContactDirectory,
): NativeTxDetailDTO {
  const fields = paidLinkDetailFields(request, transactions, directory)
  return enrichTxDetailWithContact(
    { ...buildTxDetailDTO(row), ...fields },
    fields.contactAddress,
    directory,
  )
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
    fontFamily: "Inter-Regular",
    fontSize: 16,
  },
  qrPlaceholderError: {
    color: "rgba(255,255,255,0.85)",
    fontFamily: "Inter-Regular",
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
    fontFamily: "Inter-Regular",
    fontSize: 16,
    fontWeight: "600",
  },
})
