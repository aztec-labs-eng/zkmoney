import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import { View, StyleSheet, Share, TouchableOpacity, Text, Linking } from "react-native"
import { useRouter } from "expo-router"
import {
  useAccountContext,
  useAztecContext,
  useBalance,
  useTransactions,
  useAssetContext,
  AddressBookStorage,
  type AddressEntry,
} from "@obsidion/front-core"
import { ContractService } from "@obsidion/sdk"
import { ENS_GATEWAY_URL, IS_TEST_ACCOUNT, SENDER_DISCOVERY_URL } from "../../src/config"
import { registerDevice, isDeviceRegistered } from "../../src/utils/senderDiscovery"
import { seedTestTags } from "../../src/utils/seedTestTags"
import {
  NativeHomeView,
  NativeConnectWalletView,
  NativeWalletDetailView,
  NativeContactDetailView,
  NativeManualTransferView,
  NativeNotificationsView,
  NativeQRView,
  NativeStoryView,
  NativeTxDetailView,
  type NativeContactPayload,
  type NativeTxDetailDTO,
  type NativeHomeTransactionDTO,
  type NativeOnchainWithdrawRecentWallet,
} from "../../modules/native-ui"
import { buildChatMessages, type SelectedContact } from "../../src/utils/paymentsChat"
import { avatarColorsForTag } from "../../src/utils/avatarColors"
import { WithdrawFlowNative, type WithdrawFlowHandle } from "../../src/components/WithdrawFlow"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { useDepositFlow } from "../../src/hooks/useDepositFlow"
import { resetApp } from "../../src/utils/resetApp"
import {
  transformDeposits,
  transformInFlightDeposits,
  transformInFlightWithdrawals,
  transformTransactions,
  transformWithdrawals,
  useBridgeTerminalFlashTick,
} from "./activity"
import { asyncStorageAdapter, DepositStore, type DepositRecord } from "../../src/backend"
import {
  AppNotificationStore,
  resolveNotificationTarget,
  toNativeNotificationDTO,
  type AppNotificationEntry,
  type ResolvedNotificationTarget,
} from "../../src/backend/notifications"
import { registerBridgeNotificationTargets } from "../../src/backend/notifications/bridgeNotificationTarget"
import {
  buildBridgeTxDetailDTO,
  WithdrawalStore,
  type WithdrawalRecord,
} from "../../src/backend/bridge"

registerBridgeNotificationTargets()

// ─── Top-overlay coordinator ─────────────────────────────────────────────────
//
// The 4 V2 sub-screens (Notifications / QR / Story / TxDetail) are mutually
// exclusive — at most one is visible at a time. The reducer keeps
// `active`, `hasUnviewedStory`, and `selectedTx` in lock-step so the
// completion path for Story (flip active→null AND hasUnviewedStory→false)
// lands in one render batch without the intermediate frame that separate
// useState calls would produce.

type TopOverlay = "notifications" | "qr" | "story" | "txDetail" | null

interface TopOverlayState {
  active: TopOverlay
  hasUnviewedStory: boolean
  selectedTx: NativeTxDetailDTO | null
}

function isResolvedTxDetail(
  target: ResolvedNotificationTarget,
): target is { type: "txDetail"; detail: NativeTxDetailDTO } {
  return target.type === "txDetail" && "detail" in target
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
// `DepositStore.get()` / `WithdrawalStore.get()` return the same instances.
const homeDepositStore = DepositStore.get(asyncStorageAdapter)
const homeWithdrawalStore = WithdrawalStore.get(asyncStorageAdapter)
const homeNotificationStore = AppNotificationStore.get(asyncStorageAdapter)

function HomeWithAccount() {
  const { obsidionAccount } = useAccountContext()
  const { rollupAddress } = useAztecContext()
  const { totalBalanceUsd } = useBalance()
  const { loadAssets } = useAssetContext()
  const { transactions } = useTransactions(obsidionAccount)
  const {
    setSheetVisible,
    setWithdrawFlowStartForLinkedWalletHandler,
    setWithdrawFlowStartHandler,
  } = useBottomSheet()
  const router = useRouter()

  // Seed the address book at root-tab mount. The Payments tab also reads
  // AddressBookStorage and benefits from this seed; keeping it on Home means
  // it runs on cold start regardless of which tab is opened first since Home
  // is the default route.
  useEffect(() => {
    const seedAddressBook = async () => {
      const addressBook = AddressBookStorage.get()
      await addressBook.initialize()

      const testContacts = [
        {
          name: "Maria Teixeira",
          tag: "maria",
          address: "0x15b7a9a3d3685e053bffec6bd35dfeb4beb2616831a8e93b65c0493bcb5b4138",
        },
        {
          name: "Theo",
          tag: "theo",
          address: "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12",
        },
        {
          name: "Simply Jack",
          tag: "simply-jack",
          address: "0x2393af26aa7ac639592ba4464e41ee8d28e2f138d186380922a740206fb38b4d",
        },
      ]
      for (const contact of testContacts) {
        const existing = await addressBook.findByTag(contact.tag)
        if (!existing) {
          try {
            await addressBook.addEntry(contact)
          } catch {}
        }
      }
    }
    seedAddressBook().catch(console.warn)
  }, [])

  useEffect(() => {
    if (IS_TEST_ACCOUNT && rollupAddress) {
      seedTestTags(rollupAddress).catch((err) =>
        console.warn("[seedTestTags]", err instanceof Error ? err.message : err),
      )
    }
  }, [rollupAddress])

  useEffect(() => {
    if (!obsidionAccount || !SENDER_DISCOVERY_URL) return

    const ensureRegistered = async () => {
      try {
        const registered = await isDeviceRegistered()
        if (registered) return

        const senderAddress = obsidionAccount.getAddress().toString()
        await registerDevice(
          senderAddress,
          "dGVzdA==",
          `device-${Date.now()}`,
          SENDER_DISCOVERY_URL,
        )
      } catch (err) {
        console.warn("[SenderDiscovery] Device registration failed:", err)
      }
    }
    ensureRegistered()
  }, [obsidionAccount])

  const [userTag, setUserTag] = useState("")
  useEffect(() => {
    if (!obsidionAccount) return
    const l2Address = obsidionAccount.getAddress().toString()
    fetch(`${ENS_GATEWAY_URL}/resolve-owner/${encodeURIComponent(l2Address)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.tag) setUserTag(data.tag)
      })
      .catch(() => {})
  }, [obsidionAccount])

  const handleResetApp = useCallback(() => resetApp(), [])

  // ─── Deposit flow ────────────────────────────────────────────────────────

  const handleDepositComplete = useCallback(async () => {
    // ASSET_CONSTANTS handled inside the deposit flow; here we just bump the
    // wallet balance once the flow's done.
    const usdcAddr = await ContractService.getInstance().getContractAddress("USDC")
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

  const depositFlow = useDepositFlow({ userTag, onDepositComplete: handleDepositComplete })
  const connectWalletVisible =
    depositFlow.depositFlowVisible && depositFlow.depositStep === "connect"

  const withdrawRef = useRef<WithdrawFlowHandle>(null)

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

  const l2UsdcBalance = useMemo(() => {
    const parsed = parseFloat(totalBalanceUsd)
    return Number.isFinite(parsed) ? parsed : 0
  }, [totalBalanceUsd])

  // ─── V2 Home props ──────────────────────────────────────────────────────

  const [deposits, setDeposits] = useState<DepositRecord[]>(() => homeDepositStore.list())
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>(() =>
    homeWithdrawalStore.list(),
  )
  const [appNotifications, setAppNotifications] = useState<AppNotificationEntry[]>(() =>
    homeNotificationStore.list(),
  )
  const [l1WalletContacts, setL1WalletContacts] = useState<AddressEntry[]>([])

  const refreshL1WalletContacts = useCallback(async () => {
    const addressBook = AddressBookStorage.get()
    await addressBook.initialize()
    const entries = await addressBook.getEntries()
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

  useEffect(() => {
    let cancelled = false
    void homeNotificationStore.load().then(() => {
      if (!cancelled) setAppNotifications(homeNotificationStore.list())
    })
    const unsubscribe = homeNotificationStore.onListChanged((entries) => {
      if (!cancelled) setAppNotifications(entries)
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

  const recentWithdrawWallets = useMemo<NativeOnchainWithdrawRecentWallet[]>(() => {
    const byAddress = new Map<string, NativeOnchainWithdrawRecentWallet & { startTime: number }>()

    for (const contact of l1WalletContacts) {
      if (!contact.address) continue
      const provider = contact.l1Wallet?.provider ?? "unknown"
      const key = `${provider}:${contact.address.toLowerCase()}`
      byAddress.set(key, {
        id: key,
        address: contact.address,
        alias: contact.name || contact.l1Wallet?.walletName || "",
        imageUrl: contact.avatar?.url ?? contact.l1Wallet?.imageUrl,
        provenance: contact.l1Wallet?.provenance ?? "saved-recipient",
        startTime: contact.l1Wallet?.lastUsedAt ?? 0,
      })
    }

    for (const deposit of visibleDeposits) {
      if (!deposit.walletAddress) continue
      const provider = deposit.walletProvider ?? "unknown"
      const key = `${provider}:${deposit.walletAddress.toLowerCase()}`
      const existing = byAddress.get(key)
      if (existing && existing.startTime >= deposit.startTime) continue
      byAddress.set(key, {
        id: key,
        address: deposit.walletAddress,
        alias: deposit.walletName || "",
        imageUrl: deposit.walletImageUrl,
        provenance: "deposit-attested",
        startTime: deposit.startTime,
      })
    }
    return Array.from(byAddress.values())
      .sort((a, b) => b.startTime - a.startTime)
      .slice(0, 5)
      .map((wallet) => ({
        id: wallet.id,
        address: wallet.address,
        alias: wallet.alias,
        imageUrl: wallet.imageUrl,
        provenance: wallet.provenance,
      }))
  }, [l1WalletContacts, visibleDeposits])

  const mergedTransactions = useMemo<NativeHomeTransactionDTO[]>(
    () => [
      ...transformTransactions(transactions),
      ...transformDeposits(visibleDeposits),
      ...transformWithdrawals(withdrawals),
    ],
    [transactions, visibleDeposits, withdrawals],
  )

  const homeTransactionsJson = useMemo(
    () =>
      JSON.stringify(
        [...mergedTransactions].sort((a, b) => b.timestampMs - a.timestampMs).slice(0, 5),
      ),
    [mergedTransactions],
  )

  const pendingTransactionsJson = useMemo(() => {
    const now = Date.now()
    const pendingTransactions = [
      ...transformInFlightDeposits(visibleDeposits, now),
      ...transformInFlightWithdrawals(withdrawals, now),
    ].sort((a, b) => b.timestampMs - a.timestampMs)
    return JSON.stringify(pendingTransactions)
  }, [visibleDeposits, withdrawals, terminalFlashTick])

  const notificationsJson = useMemo(
    () => JSON.stringify(appNotifications.map(toNativeNotificationDTO)),
    [appNotifications],
  )

  const hasUnreadNotifications = useMemo(
    () => appNotifications.some((notification) => !notification.read),
    [appNotifications],
  )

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

  // ─── Top-overlay coordinator ────────────────────────────────────────────

  const [topOverlay, dispatchTopOverlay] = useReducer(topOverlayReducer, initialTopOverlay)
  const [showInviteCard, setShowInviteCard] = useState(true)

  const handleScanTap = useCallback(() => {
    console.log("[Home] onScanTap fired -> opening QR overlay")
    dispatchTopOverlay({ type: "SHOW", overlay: "qr" })
  }, [])

  const handleNotificationTap = useCallback(() => {
    dispatchTopOverlay({ type: "SHOW", overlay: "notifications" })
  }, [])

  const handleNotificationRowTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id
      void (async () => {
        const notification =
          homeNotificationStore.get(id) ?? appNotifications.find((entry) => entry.id === id) ?? null
        const marked = await homeNotificationStore.markRead(id)
        const entry = notification ?? marked
        if (!entry) {
          console.warn("[Home] Notification tap missing entry:", id)
          return
        }

        const resolved = resolveNotificationTarget(entry, {
          deposits: visibleDeposits,
          withdrawals,
        })
        if (!resolved) {
          console.warn("[Home] Notification target could not be resolved:", {
            id,
            target: entry.target,
          })
          return
        }
        if (!isResolvedTxDetail(resolved)) {
          console.warn("[Home] Notification target resolved to unsupported action:", {
            id,
            target: entry.target,
            resolved,
          })
          return
        }

        dispatchTopOverlay({ type: "TX_DETAIL_SELECT", tx: resolved.detail })
      })().catch((err) => {
        console.warn("[Home] Notification tap failed:", err)
      })
    },
    [appNotifications, visibleDeposits, withdrawals],
  )

  const handleMarkAsRead = useCallback(() => {
    void homeNotificationStore.markAllRead().catch((err) => {
      console.warn("[Home] Mark as read failed:", err)
    })
  }, [])

  const handleAvatarTap = useCallback(() => {
    if (!topOverlay.hasUnviewedStory) return
    dispatchTopOverlay({ type: "SHOW", overlay: "story" })
  }, [topOverlay.hasUnviewedStory])

  const handleReceiveTap = useCallback(() => {
    dispatchTopOverlay({ type: "SHOW", overlay: "qr" })
  }, [])

  const handleStubbedTap = useCallback((label: string) => {
    console.warn(`[stubbed] ${label}`)
  }, [])

  const handleHomeTransactionTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id
      const deposit = visibleDeposits.find(
        (d) => d.depositAddress.toLowerCase() === id.toLowerCase(),
      )
      if (deposit) {
        dispatchTopOverlay({
          type: "TX_DETAIL_SELECT",
          tx: buildBridgeTxDetailDTO({ kind: "deposit", record: deposit }),
        })
        return
      }
      const withdrawal = withdrawals.find((w) => (w.l2TxHash ?? w.localId) === id)
      if (withdrawal) {
        dispatchTopOverlay({
          type: "TX_DETAIL_SELECT",
          tx: buildBridgeTxDetailDTO({ kind: "withdrawal", record: withdrawal }),
        })
        return
      }
      const tx = mergedTransactions.find((t) => t.id === id)
      if (!tx) return
      dispatchTopOverlay({ type: "TX_DETAIL_SELECT", tx: buildTxDetailDTO(tx) })
    },
    [mergedTransactions, visibleDeposits, withdrawals],
  )

  const handleBridgeBubbleTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id
      const deposit = visibleDeposits.find(
        (d) => d.depositAddress.toLowerCase() === id.toLowerCase(),
      )
      if (deposit) {
        dispatchTopOverlay({
          type: "TX_DETAIL_SELECT",
          tx: buildBridgeTxDetailDTO({ kind: "deposit", record: deposit }),
        })
        return
      }
      const withdrawal = withdrawals.find((w) => (w.l2TxHash ?? w.localId) === id)
      if (withdrawal) {
        dispatchTopOverlay({
          type: "TX_DETAIL_SELECT",
          tx: buildBridgeTxDetailDTO({ kind: "withdrawal", record: withdrawal }),
        })
      }
    },
    [visibleDeposits, withdrawals],
  )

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

  const handleStoryComplete = useCallback(() => {
    dispatchTopOverlay({ type: "STORY_COMPLETE" })
  }, [])

  const selectedTxJson = useMemo(
    () => (topOverlay.selectedTx ? JSON.stringify(topOverlay.selectedTx) : ""),
    [topOverlay.selectedTx],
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
      id: `l1:${walletAddressFull.toLowerCase()}`,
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

  const qrPayload = useMemo(() => {
    const bareHandle = userTag || "me"
    return `zkmoney/pay/me/${bareHandle}`
  }, [userTag])

  const handleQrShare = useCallback(async () => {
    try {
      await Share.share({ message: qrPayload })
    } catch (error) {
      console.warn("[Home] qr-share failed", error)
    }
  }, [qrPayload])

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
        showInviteCard={showInviteCard}
        transactions={homeTransactionsJson}
        pendingTransactions={pendingTransactionsJson}
        onScanTap={handleScanTap}
        onNotificationTap={handleNotificationTap}
        onAvatarTap={handleAvatarTap}
        onDepositTap={handleAddFundsTap}
        onSendTap={handleSendFundsTap}
        onReceiveTap={handleReceiveTap}
        onMoreTap={() => handleStubbedTap("more")}
        onInviteTap={() => handleStubbedTap("invite")}
        onInviteDismiss={() => setShowInviteCard(false)}
        onBalanceErrorClose={() => handleStubbedTap("balance-error close")}
        onBalanceErrorReport={() => handleStubbedTap("balance-error report")}
        onTransactionTap={handleHomeTransactionTap}
        onSeeAllTap={handleSeeAllTap}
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
      />

      {!depositFlow.depositFlowVisible && topOverlay.active === null && (
        <TouchableOpacity
          style={styles.resetButton}
          onPress={handleResetApp}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        >
          <Text style={styles.resetText}>Reset</Text>
        </TouchableOpacity>
      )}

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

      {topOverlay.active === "qr" && (
        <NativeQRView
          style={[StyleSheet.absoluteFill, { zIndex: 99 }]}
          visible
          userName={userName}
          userHandle={userHandle}
          payload={qrPayload}
          displayLabel={qrPayload}
          onBack={handleTopOverlayClose}
          onHelp={() => handleStubbedTap("qr-help")}
          onShare={handleQrShare}
          onScan={() => console.log("[Home] qr-scan button tapped")}
          onScanResult={(e) => {
            console.log("[Home] qr-scan result:", e.nativeEvent.payload)
            handleTopOverlayClose()
          }}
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
    outgoingLink: "transferSent",
    received: "transferReceived",
    incomingRequest: "transferReceived",
  }
  return {
    id: tx.id,
    kind: kindMap[tx.kind],
    counterparty: tx.counterparty,
    amountFormatted: tx.amountFormatted,
    createdOn: new Date(tx.timestampMs).toLocaleString(),
    transactionId: tx.pending ? "Pending" : tx.id.slice(0, 12),
    state: tx.pending
      ? { kind: "pending", progress: 0.3, timeRemaining: "3 minutes remaining..." }
      : { kind: "completed" },
    steps: [],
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
})
