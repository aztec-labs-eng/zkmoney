import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import { View, StyleSheet, Alert, Share, TouchableOpacity, Text } from "react-native"
import { useRouter } from "expo-router"
import {
  useAccountContext,
  useAztecContext,
  useBalance,
  useTransactions,
  useAssetContext,
  useTokenAction,
  Token as TokenSDK,
  TransactionService,
  getEstTime,
  ASSET_CONSTANTS,
  Transaction,
  TagService,
  normalizeTag,
  AddressBookStorage,
} from "@obsidion/front-core"
import { QueueStatus, ContractService } from "@obsidion/sdk"
import { ENS_GATEWAY_URL, IS_TEST_ACCOUNT, SENDER_DISCOVERY_URL } from "../../src/config"
import {
  announceTransfer,
  registerDevice,
  isDeviceRegistered,
} from "../../src/utils/senderDiscovery"
import { seedTestTags, TEST_CONTACTS } from "../../src/utils/seedTestTags"
import { provingProgress } from "@aztec/pxe/proving-progress"
import {
  NativeHomeView,
  NativeNewPaymentView,
  NativeContactPaymentHistoryView,
  NativeSendFundsContactView,
  NativeConnectWalletView,
  NativeWalletDetailView,
  NativeWalletHistoryView,
  NativeManualTransferView,
  NativeNotificationsView,
  NativeQRView,
  NativeStoryView,
  NativeTxDetailView,
  type NativeTxDetailDTO,
  type NativeHomeTransactionDTO,
} from "../../modules/native-ui"
import { SendFundsLinkNative } from "../../src/components/SendFundsLinkNative"
import { ClaimPaylinkNative } from "../../src/components/ClaimPaylinkNative"
import { WithdrawFlowNative, type WithdrawFlowHandle } from "../../src/components/WithdrawFlow"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { useDepositFlow } from "../../src/hooks/useDepositFlow"
import { resetApp } from "../../src/utils/resetApp"
import { transformDeposits, transformTransactions, transformWithdrawals } from "./activity"
import { asyncStorageAdapter, DepositStore, type DepositRecord } from "../../src/backend"
import { WithdrawalStore, type WithdrawalRecord } from "../../src/backend/bridge"

type SendStep = "amount" | "confirm" | "sending" | "success" | "failed"

interface SelectedContact {
  id: string
  name: string
  tag: string
}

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

function HomeWithAccount() {
  const { obsidionAccount } = useAccountContext()
  const { rollupAddress } = useAztecContext()
  const { totalBalanceUsd, usdcAsset } = useBalance()
  const { tokenService, loadAssets } = useAssetContext()
  const { sendToken } = useTokenAction(tokenService)
  const { transactions, refresh: refreshTransactions } = useTransactions(obsidionAccount)
  const { setSheetVisible, setTabBarHidden, setWithdrawFlowStartForLinkedWalletHandler } =
    useBottomSheet()
  const router = useRouter()

  const [contactsJson, setContactsJson] = useState("[]")
  const [addContactState, setAddContactState] = useState("idle")
  const [addContactError, setAddContactError] = useState("")

  const refreshContacts = useCallback(async () => {
    const addressBook = AddressBookStorage.get()
    const entries = await addressBook.getEntries()
    const mapped = entries
      .filter((e) => e.tag)
      .map((e) => ({
        id: e.tag!,
        name: e.name,
        tag: `@${e.tag}.zk.money`,
      }))
    setContactsJson(JSON.stringify(mapped))
  }, [])

  useEffect(() => {
    const seedAndLoad = async () => {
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

      await refreshContacts()
    }
    seedAndLoad().catch(console.warn)
  }, [])

  const handleAddContact = useCallback(
    async (event: { nativeEvent: { tag: string; name: string } }) => {
      const tag = normalizeTag(event.nativeEvent.tag)
      if (!tag) return

      const contactName = event.nativeEvent.name?.trim() || tag

      setAddContactState("resolving")
      setAddContactError("")

      try {
        const addressBook = AddressBookStorage.get()
        const existing = await addressBook.findByTag(tag)
        if (existing) {
          setAddContactState("error")
          setAddContactError(`@${tag}.zk.money is already in your contacts`)
          return
        }

        const tagService = new TagService(ENS_GATEWAY_URL)
        const result = await tagService.resolveL2(tag, rollupAddress ?? "")

        if ("retired" in result) {
          setAddContactState("error")
          setAddContactError(`Tag retired — now @${result.successor}.zk.money`)
          return
        }

        await addressBook.addEntry({ name: contactName, tag, address: result.l2Address })
        await refreshContacts()

        setAddContactState("success")
        setTimeout(() => setAddContactState("idle"), 2000)
      } catch (err) {
        setAddContactState("error")
        setAddContactError(err instanceof Error ? err.message : "Could not resolve tag")
      }
    },
    [rollupAddress, refreshContacts],
  )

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

  // ─── Existing bottom-sheet overlays (preserved) ──────────────────────────

  const [newPaymentVisible, setNewPaymentVisibleRaw] = useState(false)
  const [contactHistoryVisible, setContactHistoryVisibleRaw] = useState(false)
  const [sendContactVisible, setSendContactVisibleRaw] = useState(false)
  const [sendLinkVisible, setSendLinkVisibleRaw] = useState(false)
  const [claimPaylinkVisible, setClaimPaylinkVisibleRaw] = useState(false)

  const handleDepositComplete = useCallback(async () => {
    const usdc = ASSET_CONSTANTS.USDC
    const usdcAddr = await ContractService.getInstance().getContractAddress("USDC")
    if (usdcAddr) {
      loadAssets({
        bypassLoadingCheck: true,
        tokensToUpdateBalance: [
          {
            address: usdcAddr.toString(),
            symbol: usdc.symbol,
            decimals: usdc.decimals,
            name: usdc.name,
          },
        ],
      })
    }
  }, [loadAssets])

  const depositFlow = useDepositFlow({ userTag, onDepositComplete: handleDepositComplete })

  const withdrawRef = useRef<WithdrawFlowHandle>(null)

  useEffect(() => {
    setWithdrawFlowStartForLinkedWalletHandler((params) => {
      withdrawRef.current?.openForLinkedWallet(params)
    })
    return () => {
      setWithdrawFlowStartForLinkedWalletHandler(() => {})
    }
  }, [setWithdrawFlowStartForLinkedWalletHandler])

  const l2UsdcBalance = useMemo(() => {
    const parsed = parseFloat(totalBalanceUsd)
    return Number.isFinite(parsed) ? parsed : 0
  }, [totalBalanceUsd])

  const setNewPaymentVisible = useCallback(
    (visible: boolean) => {
      setNewPaymentVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  const setContactHistoryVisible = useCallback(
    (visible: boolean) => {
      setContactHistoryVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  const setSendContactVisible = useCallback(
    (visible: boolean) => {
      setSendContactVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  const setSendLinkVisible = useCallback(
    (visible: boolean) => {
      setSendLinkVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  const setClaimPaylinkVisible = useCallback(
    (visible: boolean) => {
      setClaimPaylinkVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  // ─── Send flow state ─────────────────────────────────────────────────────

  const [sendStep, setSendStep] = useState<SendStep>("amount")
  const [selectedContact, setSelectedContact] = useState<SelectedContact | null>(null)
  const [enteredAmount, setEnteredAmount] = useState("")
  const [sendError, setSendError] = useState("")
  const [provingStage, setProvingStage] = useState("")
  const [provingElapsed, setProvingElapsed] = useState(0)
  const provingStartRef = useRef<number>(0)
  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    const handleStageStart = ({ stage, startTime }: { stage: string; startTime: number }) => {
      setProvingStage(stage)
      provingStartRef.current = startTime
      setProvingElapsed(0)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
      provingTimerRef.current = setInterval(() => {
        setProvingElapsed(Math.floor((Date.now() - provingStartRef.current) / 1000))
      }, 1000)
    }

    const handleStageComplete = ({ stage }: { stage: string }) => {
      if (stage === "mining") {
        setProvingStage("")
        if (provingTimerRef.current) clearInterval(provingTimerRef.current)
      }
    }

    const handleReset = () => {
      setProvingStage("")
      setProvingElapsed(0)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }

    provingProgress.on("stage-start", handleStageStart)
    provingProgress.on("stage-complete", handleStageComplete)
    provingProgress.on("reset", handleReset)

    return () => {
      provingProgress.off("stage-start", handleStageStart)
      provingProgress.off("stage-complete", handleStageComplete)
      provingProgress.off("reset", handleReset)
      if (provingTimerRef.current) clearInterval(provingTimerRef.current)
    }
  }, [])

  // ─── V2 Home props ──────────────────────────────────────────────────────

  const [deposits, setDeposits] = useState<DepositRecord[]>(() => homeDepositStore.list())
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>(() =>
    homeWithdrawalStore.list(),
  )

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
      const tx = mergedTransactions.find((t) => t.id === id)
      if (!tx) return
      dispatchTopOverlay({ type: "TX_DETAIL_SELECT", tx: buildTxDetailDTO(tx) })
    },
    [mergedTransactions],
  )

  const handleSeeAllTap = useCallback(() => {
    router.navigate("/activity")
  }, [router])

  const handleTopOverlayClose = useCallback(() => {
    dispatchTopOverlay({ type: "HIDE" })
  }, [])

  const handleStoryComplete = useCallback(() => {
    dispatchTopOverlay({ type: "STORY_COMPLETE" })
  }, [])

  const selectedTxJson = useMemo(
    () => (topOverlay.selectedTx ? JSON.stringify(topOverlay.selectedTx) : ""),
    [topOverlay.selectedTx],
  )

  // ─── Existing flows ──────────────────────────────────────────────────────

  const contactTransactionsJson = useMemo(() => {
    if (!selectedContact) return "[]"
    const normalized = normalizeTag(selectedContact.tag)
    const contactAddress = TEST_CONTACTS.find((c) => c.tag === normalized)?.l2Address
    if (!contactAddress) return "[]"

    const filtered = transactions.filter((tx: Transaction) => {
      if (!("token" in tx) || !tx.token) return false
      const isSend = tx.action === "send"
      const toAddr = isSend && "to" in tx ? (tx as any).to : undefined
      const fromAddr = !isSend && "from" in tx ? (tx as any).from : undefined
      return toAddr === contactAddress || fromAddr === contactAddress
    })

    return JSON.stringify(
      filtered.map((tx: Transaction) => ({
        id: (tx as any).txHash || (tx as any).queueId || String(tx.timestamp),
        type: tx.action === "send" ? "sent" : "received",
        label: selectedContact.name,
        amount: (tx as any).token?.amount ?? 0,
        symbol: (tx as any).token?.symbol ?? "USDC",
        price: (tx as any).token?.price ?? 1,
        timestamp: tx.timestamp,
        status: tx.status,
      })),
    )
  }, [selectedContact, transactions])

  const handleAddFundsTap = useCallback(() => {
    setSheetVisible(true)
  }, [setSheetVisible])

  const handleSendFundsTap = useCallback(() => {
    setNewPaymentVisible(true)
  }, [setNewPaymentVisible])

  const handleNewPaymentBack = useCallback(() => {
    setNewPaymentVisible(false)
  }, [setNewPaymentVisible])

  const handleContactTap = useCallback(
    (event: { nativeEvent: { id: string; name: string; tag: string } }) => {
      const { id, name, tag } = event.nativeEvent
      setSelectedContact({ id, name, tag })
      setNewPaymentVisible(false)
      setContactHistoryVisible(true)
    },
    [setNewPaymentVisible, setContactHistoryVisible],
  )

  const handleContactHistoryBack = useCallback(() => {
    setContactHistoryVisible(false)
    setNewPaymentVisible(true)
  }, [setContactHistoryVisible, setNewPaymentVisible])

  const handleContactHistorySend = useCallback(() => {
    setContactHistoryVisible(false)
    setSendStep("amount")
    setEnteredAmount("")
    setSendError("")
    setSendContactVisible(true)
  }, [setContactHistoryVisible, setSendContactVisible])

  const handleAmountEntered = useCallback((event: { nativeEvent: { amount: string } }) => {
    const { amount } = event.nativeEvent
    setEnteredAmount(amount)
    setSendStep("confirm")
  }, [])

  const handleSendBack = useCallback(() => {
    if (sendStep === "confirm") {
      setSendStep("amount")
    } else {
      setSendContactVisible(false)
      setContactHistoryVisible(true)
    }
  }, [sendStep, setSendContactVisible, setContactHistoryVisible])

  const handleSendDone = useCallback(async () => {
    setSendContactVisible(false)
    setNewPaymentVisible(false)
    setSendStep("amount")
    setSelectedContact(null)
    setEnteredAmount("")
    setSendError("")
    refreshTransactions()

    const usdc = ASSET_CONSTANTS.USDC
    const usdcAddr = await ContractService.getInstance().getContractAddress("USDC")
    if (usdcAddr) {
      loadAssets({
        bypassLoadingCheck: true,
        tokensToUpdateBalance: [
          {
            address: usdcAddr.toString(),
            symbol: usdc.symbol,
            decimals: usdc.decimals,
            name: usdc.name,
          },
        ],
      })
    }
  }, [refreshTransactions, loadAssets, setSendContactVisible, setNewPaymentVisible])

  const handleRetry = useCallback(() => {
    setSendStep("confirm")
    setSendError("")
  }, [])

  const handleConfirmSend = useCallback(async () => {
    if (!usdcAsset || !obsidionAccount || !tokenService || !selectedContact) {
      Alert.alert("Error", "Account, token, or token service not available")
      return
    }

    setSendStep("sending")
    setSendError("")

    const transactionService = TransactionService.getInstance()
    let queueId: string | undefined

    try {
      queueId = await transactionService.startTrackingTx(
        "send",
        await getEstTime(240000),
        tokenService,
      )

      const token: TokenSDK = {
        address: usdcAsset.address,
        name: usdcAsset.name,
        symbol: usdcAsset.symbol,
        decimals: usdcAsset.decimals,
      }

      const tagService = new TagService(ENS_GATEWAY_URL)
      const resolveResult = await tagService.resolveL2(selectedContact.tag, rollupAddress ?? "")
      if ("retired" in resolveResult) {
        Alert.alert(
          "Tag Changed",
          `@${selectedContact.tag}.zk.money has been changed to @${resolveResult.successor}.zk.money. Please update your contact.`,
        )
        setSendStep("failed")
        setSendError("Recipient tag is no longer active")
        return
      }
      const recipientAddress = resolveResult.l2Address

      const result = await sendToken(token, recipientAddress, enteredAmount)

      if (result) {
        const txHash = await result.txHash

        if (txHash && queueId) {
          transactionService.recordTransaction(queueId, txHash, "send", {
            token: {
              address: usdcAsset.address,
              name: usdcAsset.name,
              symbol: usdcAsset.symbol,
              decimals: usdcAsset.decimals,
              logo: usdcAsset.logo,
              amount: parseFloat(enteredAmount),
              price: usdcAsset.price,
            },
            recipient: recipientAddress,
          })
        }

        await result.txPromise
        provingProgress.emitStageComplete("mining")

        if (SENDER_DISCOVERY_URL && resolveResult.taggingPublicKey) {
          const myAddress = obsidionAccount.getAddress().toString()
          announceTransfer(
            myAddress,
            recipientAddress,
            resolveResult.taggingPublicKey,
            SENDER_DISCOVERY_URL,
          ).catch((err) => console.warn("[SenderDiscovery] Announcement failed:", err))
        }

        if (queueId) {
          transactionService.completeTransaction(queueId, QueueStatus.SUCCESS, txHash)
        }

        setSendStep("success")
        setTimeout(handleSendDone, 2000)
      } else {
        provingProgress.emitReset()
        if (queueId) {
          transactionService.completeTransaction(queueId, QueueStatus.FAILED, "Send returned null")
        }
        setSendError("Transaction returned no result")
        setSendStep("failed")
      }
    } catch (error) {
      console.error(
        "Send transaction error:",
        error instanceof Error ? error.message : error,
        error instanceof Error ? error.stack : "",
        (error as any)?.rawAssertionPayload
          ? JSON.stringify((error as any).rawAssertionPayload)
          : "",
      )
      provingProgress.emitReset()
      if (queueId) {
        transactionService.completeTransaction(
          queueId,
          QueueStatus.FAILED,
          error instanceof Error ? error.message : "Unknown error",
        )
      }
      setSendError(error instanceof Error ? error.message : "Unknown error")
      setSendStep("failed")
    }
  }, [
    usdcAsset,
    obsidionAccount,
    tokenService,
    selectedContact,
    enteredAmount,
    rollupAddress,
    sendToken,
    handleSendDone,
  ])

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
        showInviteCard={showInviteCard}
        transactions={homeTransactionsJson}
        pendingTransactions="[]"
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

      <NativeNewPaymentView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={newPaymentVisible ? "auto" : "none"}
        visible={newPaymentVisible}
        contacts={contactsJson}
        addContactState={addContactState}
        addContactError={addContactError}
        onBack={handleNewPaymentBack}
        onContactTap={handleContactTap}
        onNewContactTap={handleAddContact}
        onGoToContactsTap={() => {}}
        onPaymentMethodTap={(event) => {
          if (event.nativeEvent.id === "payment-link") {
            setSendLinkVisible(true)
          } else if (event.nativeEvent.id === "claim-paylink") {
            setClaimPaylinkVisible(true)
          } else if (event.nativeEvent.id === "send-to-l1") {
            setNewPaymentVisible(false)
            withdrawRef.current?.openSendToL1()
          }
        }}
        onDepositTap={() => {
          setNewPaymentVisible(false)
          void depositFlow.openDepositFlow()
        }}
      />

      <NativeContactPaymentHistoryView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={contactHistoryVisible ? "auto" : "none"}
        visible={contactHistoryVisible}
        contactName={selectedContact?.name ?? ""}
        contactTag={selectedContact?.tag ?? ""}
        transactions={contactTransactionsJson}
        onBack={handleContactHistoryBack}
        onSend={handleContactHistorySend}
        onRequest={() => {}}
        onMoreTap={() => {}}
      />

      <NativeSendFundsContactView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={sendContactVisible ? "auto" : "none"}
        visible={sendContactVisible}
        contactName={selectedContact?.name ?? ""}
        contactTag={selectedContact?.tag ?? ""}
        step={sendStep}
        amount={enteredAmount}
        fee="Free (sponsored)"
        errorMessage={sendError}
        provingStage={provingStage}
        provingElapsed={provingElapsed}
        onBack={handleSendBack}
        onAmountEntered={handleAmountEntered}
        onConfirmTap={handleConfirmSend}
        onDone={handleSendDone}
        onRetry={handleRetry}
      />

      <SendFundsLinkNative
        visible={sendLinkVisible}
        onBack={() => setSendLinkVisible(false)}
        onDone={() => setSendLinkVisible(false)}
      />

      <ClaimPaylinkNative
        visible={claimPaylinkVisible}
        onBack={() => setClaimPaylinkVisible(false)}
        onDone={() => setClaimPaylinkVisible(false)}
      />

      <NativeConnectWalletView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={
          depositFlow.depositFlowVisible && depositFlow.depositStep === "connect" ? "auto" : "none"
        }
        visible={depositFlow.depositFlowVisible}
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

      <NativeWalletHistoryView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={
          depositFlow.depositFlowVisible && depositFlow.depositStep === "history" ? "auto" : "none"
        }
        visible={depositFlow.depositFlowVisible && depositFlow.depositStep === "history"}
        {...depositFlow.walletHistoryViewProps}
        onWithdrawTap={() =>
          withdrawRef.current?.openForLinkedWallet({
            address: depositFlow.walletHistoryAddressFull,
            alias: depositFlow.walletHistoryViewProps.walletName,
          })
        }
        onWithdrawToNewAddressTap={() => withdrawRef.current?.openToNewAddress()}
        onRetryFinalizationTap={(e) => withdrawRef.current?.retry(e.nativeEvent.handle)}
        onOpenExplorer={(e) => withdrawRef.current?.openExplorer(e.nativeEvent.hash)}
        withdrawEnabled={l2UsdcBalance > 0}
      />

      <NativeManualTransferView
        style={[StyleSheet.absoluteFill, { zIndex: 1 }]}
        pointerEvents={
          depositFlow.depositFlowVisible && depositFlow.depositStep === "manual" ? "auto" : "none"
        }
        visible={depositFlow.depositFlowVisible && depositFlow.depositStep === "manual"}
        {...depositFlow.manualTransferProps}
      />

      <WithdrawFlowNative ref={withdrawRef} balance={l2UsdcBalance} />

      {!newPaymentVisible &&
        !contactHistoryVisible &&
        !sendContactVisible &&
        !sendLinkVisible &&
        !claimPaylinkVisible &&
        !depositFlow.depositFlowVisible &&
        topOverlay.active === null && (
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
          notifications="[]"
          onBack={handleTopOverlayClose}
          onSettings={() => handleStubbedTap("notification-settings")}
          onClearAll={() => handleStubbedTap("clear-all notifications")}
          onNotificationTap={(e) => handleStubbedTap(`notification-tap ${e.nativeEvent.id}`)}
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
