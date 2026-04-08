import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, StyleSheet, Alert, TouchableOpacity, Text, DevSettings, Share } from "react-native"
import * as Clipboard from "expo-clipboard"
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
} from "@obsidion/front-core"
import { AUTH_TYPE, QueueStatus, ContractService } from "@obsidion/sdk"
import {
  signTagRegistration,
  signTagUpdate,
  computeRegisterMessage,
  computeUpdateMessage,
} from "../../src/utils/tagAuth"
import { ENS_GATEWAY_URL, IS_TEST_ACCOUNT, IS_SIMULATOR } from "../../src/config"
import { SecureKeys } from "@obsidion/react-native-keys"
import AsyncStorage from "@react-native-async-storage/async-storage"
import { TagAttestService } from "../../src/backend/TagAttestService"
import { seedTestTags, TEST_CONTACTS } from "../../src/utils/seedTestTags"
import { provingProgress } from "@aztec/pxe/proving-progress"
import {
  NativeHomeView,
  NativeNewPaymentView,
  NativeContactPaymentHistoryView,
  NativeSendFundsContactView,
  NativeOnboardingView,
  NativeProfileView,
  NativeConnectWalletView,
  NativeWalletDetailView,
  NativeWalletHistoryView,
  NativeManualTransferView,
  type CardData,
  type WalletItemData,
  type WalletHistoryTransaction,
  type BridgeProgress,
  type ProgressStep,
  type ProgressStepKey,
} from "../../modules/native-ui"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { useWalletConnect } from "../../src/contexts/WalletConnectContext"
import { WALLETS, type ListedWallet } from "../../src/wallet/wallets"
import {
  MAINNET_CHAIN,
  MAINNET_USDC_ADDRESS,
  MOCK_ERC20_ADDRESS,
  TARGET_CHAIN,
} from "../../src/wallet/config"
import { buildErc20TransferUriWithoutAmount } from "../../src/wallet/eip681"
import type { Address } from "viem"
import {
  asyncStorageAdapter,
  DepositStore,
  type DepositRecord,
  groupDeposits,
  findGroupForDeposit,
} from "../../src/backend"
import { useEnrollment } from "../../src/contexts/EnrollmentContext"
import {
  getAppAttestCircuitManifest,
  getAppAttestVkBase64,
} from "../../src/backend/appAttest/appAttestCircuit"
import { generate } from "random-words"
import { deriveStealthKeys, extractViewingKeyNode } from "@obsidion/l1-bridge/stealth"
import { computeRegistrationMessageHash, signWithSecp256k1 } from "@/utils/stealthAuth"
import assert from "assert"

// Fixed step pipeline for the L1→L2 stealth bridge. Order matters — the
// SwiftUI dot row renders these left-to-right.
const PROGRESS_STEP_KEYS: readonly ProgressStepKey[] = [
  "l1",
  "detect",
  "sweep",
  "claim",
  "done",
] as const

const PROGRESS_STEP_LABELS: Record<ProgressStepKey, string> = {
  l1: "L1 confirmed",
  detect: "Detected",
  sweep: "Swept",
  claim: "Claimed",
  done: "Done",
}

const CURRENT_LABELS: Record<DepositRecord["phase"], string> = {
  // Hidden from the UI — the WalletHistory and Activity feeds filter
  // awaiting_funds records out — but this map must be exhaustive over
  // DepositPhase, so include a placeholder.
  awaiting_funds: "",
  l1_pending: "Sending to L1",
  detecting: "Waiting for relayer",
  sweeping: "Sweeping",
  claiming: "Claiming",
  stalled: "Reconnecting…",
  done: "",
  failed: "Bridge failed",
}

/**
 * Canonical Reown Coinbase wallet ID. Used to detect when the user picks
 * Coinbase from the wallet picker so we can route through the EIP-681
 * deeplink path instead of WalletConnect (Coinbase doesn't speak WC v2;
 * its MWP requires a Universal Link callback we don't have set up).
 *
 * Must match the `id` of the Coinbase entry in `src/wallet/wallets.ts`.
 */
const COINBASE_WALLET_ID = "fd20dc426fb37566d803205b19bbc1d4096b248ac04548e3cfb6b3a38bd033aa"

/**
 * Maps a deposit phase onto the index of the *currently active* step in
 * PROGRESS_STEP_KEYS. Steps before this index are "done"; steps after are
 * "pending"; the step at this index is "current" (or "failed"/"stalled").
 *
 *   l1_pending → 0  (L1 in flight)
 *   detecting  → 1  (relayer hasn't picked it up)
 *   sweeping   → 2  (relayer running)
 *   claiming   → 3  (L2 claim in flight)
 *   done       → 5  (all done — beyond the array)
 *   failed     → use the next-expected step (best-effort heuristic)
 */
function phaseToCurrentIndex(phase: DepositRecord["phase"]): number {
  switch (phase) {
    case "l1_pending":
      return 0
    case "detecting":
      return 1
    case "sweeping":
      return 2
    case "claiming":
      return 3
    case "done":
      return 5
    case "failed":
    case "stalled":
      // Without per-step failure tracking we can't pinpoint where it broke.
      // Default to "detect" as a reasonable midpoint — when we add per-step
      // timestamps we'll replace this with the actual failed step.
      return 1
    default:
      return 0
  }
}

function recordToProgress(record: DepositRecord): BridgeProgress | undefined {
  if (record.phase === "done") return undefined

  const currentIdx = phaseToCurrentIndex(record.phase)
  const isFailed = record.phase === "failed"
  const isStalled = record.phase === "stalled"

  const steps: ProgressStep[] = PROGRESS_STEP_KEYS.map((key, idx) => {
    let state: ProgressStep["state"]
    if (idx < currentIdx) {
      state = "done"
    } else if (idx === currentIdx) {
      state = isFailed ? "failed" : isStalled ? "stalled" : "current"
    } else {
      state = "pending"
    }
    return { key, label: PROGRESS_STEP_LABELS[key], state }
  })

  return {
    steps,
    currentLabel: CURRENT_LABELS[record.phase] ?? "",
    isExpandable: true,
  }
}

// Map a single DepositRecord to the SwiftUI WalletHistoryTransaction shape.
// Extracted from walletHistoryProps so the grouped path can call it in a loop.
function depositRecordToTransaction(record: DepositRecord): WalletHistoryTransaction {
  const date = new Date(record.startTime)
  return {
    id: record.depositAddress,
    type: "deposit",
    amount: `$${record.amount}`,
    timeLabel: date.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }),
    dateLabel: date.toLocaleDateString(undefined, {
      day: "2-digit",
      month: "long",
    }),
    status:
      record.phase === "failed" ? "failed" : record.phase === "done" ? "confirmed" : "pending",
    errorMessage: record.error,
    bridgePhase: record.phase === "l1_pending" ? "" : record.phase,
    progress: recordToProgress(record),
  }
}

// ─── Home with Account ───────────────────────────────────────────────────────

type SendStep = "amount" | "confirm" | "sending" | "success" | "failed"

interface SelectedContact {
  id: string
  name: string
  tag: string
}

function HomeWithAccount() {
  const { obsidionAccount, getSecretKey, recoverSigningKey } = useAccountContext()
  const { rollupAddress } = useAztecContext()
  const { totalBalanceUsd, usdcAsset } = useBalance()
  const { tokenService, loadAssets } = useAssetContext()
  const { sendToken } = useTokenAction(tokenService)
  const { transactions, refresh: refreshTransactions } = useTransactions(obsidionAccount)
  const {
    setSheetVisible,
    setTabBarHidden,
    setDepositFlowStartHandler,
    setWalletHistoryOpenHandler,
  } = useBottomSheet()
  const {
    enroll: enrollSponsorZk,
    isEnrolled,
    isEnrolling,
    error: sponsorZkError,
  } = useEnrollment()
  const walletConnect = useWalletConnect()

  const handleEnrollSponsorZk = useCallback(() => {
    try {
      console.log("[HomeTab] Starting Sponsor ZK enrollment...")
      const circuitManifest = getAppAttestCircuitManifest()
      const vk = getAppAttestVkBase64()
      enrollSponsorZk(circuitManifest, vk)
    } catch (err) {
      console.error("[HomeTab] Sponsor ZK enrollment error:", err)
      Alert.alert("Enrollment Error", err instanceof Error ? err.message : "Unknown error")
    }
  }, [enrollSponsorZk])

  // Seed test tags on mount
  useEffect(() => {
    if (IS_TEST_ACCOUNT) {
      seedTestTags(rollupAddress).catch((err) =>
        console.warn("[seedTestTags]", err instanceof Error ? err.message : err),
      )
    }
  }, [])

  // Profile state
  const [profileVisible, setProfileVisible] = useState(false)
  const [userTag, setUserTag] = useState("")
  const [isEditingTag, setIsEditingTag] = useState(false)
  const [editTagError, setEditTagError] = useState("")

  // Recovery state
  const [isRecoveringKey, setIsRecoveringKey] = useState(false)
  const [recoveryStatus, setRecoveryStatus] = useState("")
  const recoveringRef = useRef(false)

  const handleRecoverSigningKey = useCallback(async () => {
    if (recoveringRef.current) return
    recoveringRef.current = true
    setIsRecoveringKey(true)
    setRecoveryStatus("")
    try {
      const success = await recoverSigningKey((status) => setRecoveryStatus(status))
      if (success) {
        Alert.alert("Success", "Signing key recovered successfully")
      }
    } catch (err) {
      Alert.alert("Recovery Failed", err instanceof Error ? err.message : "Unknown error")
    } finally {
      recoveringRef.current = false
      setIsRecoveringKey(false)
    }
  }, [recoverSigningKey])

  // Fetch user's tag on mount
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

  const handleEditTag = useCallback(() => {
    if (!obsidionAccount || !userTag) return
    const l2Address = obsidionAccount.getAddress().toString()
    Alert.prompt("Edit Tag", `Current: @${userTag}.zkmoney\nEnter new tag:`, async (newTag) => {
      if (!newTag || newTag.trim() === "") return
      const normalized = newTag.trim().toLowerCase()
      setIsEditingTag(true)
      setEditTagError("")
      try {
        const secretKey = await getSecretKey()
        if (!secretKey) throw new Error("Secret key not available")
        const { signature } = await signTagUpdate(secretKey, userTag, normalized, l2Address)

        const tagAttestService = new TagAttestService()
        const msgHash = computeUpdateMessage(userTag, normalized, l2Address)
        const { attestAssertion, attestKeyId } = await tagAttestService
          .generateTagAssertion(Buffer.from(msgHash))
          .catch(() => ({}) as { attestAssertion?: string; attestKeyId?: string })

        const tagService = new TagService(ENS_GATEWAY_URL)
        await tagService.updateTag(
          userTag,
          normalized,
          l2Address,
          signature,
          attestAssertion,
          attestKeyId,
        )
        setUserTag(normalized)
        Alert.alert("Success", `Tag updated to @${normalized}.zkmoney`)
      } catch (err) {
        setEditTagError(err instanceof Error ? err.message : "Update failed")
      } finally {
        setIsEditingTag(false)
      }
    })
  }, [obsidionAccount, userTag, getSecretKey])

  const handleResetApp = useCallback(() => {
    Alert.alert("Reset App", "Clear all data and restart? This will delete your account.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Reset",
        style: "destructive",
        onPress: async () => {
          try {
            await AsyncStorage.clear()
            try {
              await SecureKeys.deleteMasterSecret()
            } catch {}
            console.log("[Reset] All data cleared, reloading...")
            DevSettings.reload()
          } catch (err) {
            Alert.alert("Error", err instanceof Error ? err.message : "Reset failed")
          }
        },
      },
    ])
  }, [])

  // Modal visibility
  const [newPaymentVisible, setNewPaymentVisibleRaw] = useState(false)
  const [contactHistoryVisible, setContactHistoryVisibleRaw] = useState(false)
  const [sendContactVisible, setSendContactVisibleRaw] = useState(false)

  // Deposit flow state
  const [depositFlowVisible, setDepositFlowVisibleRaw] = useState(false)
  const [depositStep, setDepositStep] = useState<"connect" | "detail" | "history" | "manual">(
    "connect",
  )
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
  /** Snapshot of all DepositStore records, kept in sync via subscription so
   *  the WalletHistory screen re-renders as the bridge phase advances. */
  const [storeRecords, setStoreRecords] = useState<DepositRecord[]>(() =>
    DepositStore.get(asyncStorageAdapter).list(),
  )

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

  const setDepositFlowVisible = useCallback(
    (visible: boolean) => {
      setDepositFlowVisibleRaw(visible)
      setTabBarHidden(visible)
    },
    [setTabBarHidden],
  )

  // Register the deposit flow start handler for the BottomSheet context
  useEffect(() => {
    setDepositFlowStartHandler(async () => {
      // Clear any cached WalletConnect session before showing the picker.
      // Without this, ConnectionsController.state from a previous app run
      // makes the auto-sync effect in WalletConnectContext flip the reducer
      // to "connected" on mount, which trips the transition effect below
      // and skips straight to the deposit amount screen — the user never
      // sees the wallet list. disconnect() is idempotent, so this is safe
      // even when there's no active session.
      try {
        await walletConnect.disconnect()
      } catch (err) {
        console.warn("[DepositFlow] disconnect before open failed:", err)
      }

      setDepositStep("connect")
      setDepositAmount("")
      setDepositTxHash(null)
      setDepositTimestamp(null)
      setViewingDepositAddress(null)
      setSelectedExternalWallet(null)
      walletConnect.resetTransaction()
      setDepositFlowVisible(true)
    })
  }, [setDepositFlowStartHandler, setDepositFlowVisible, walletConnect])

  // Register the WalletHistory open handler so other tabs (Activity) can ask
  // us to re-open the lifecycle screen for a specific historical deposit.
  useEffect(() => {
    setWalletHistoryOpenHandler((depositAddress) => {
      setViewingDepositAddress(depositAddress)
      setDepositStep("history")
      setDepositFlowVisible(true)
    })
  }, [setWalletHistoryOpenHandler, setDepositFlowVisible])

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
    try {
      await walletConnect.generateDepositAddress(userTag)
      setDepositStep("detail")
    } catch (err) {
      console.error("[Deposit] Failed to generate deposit address:", err)
      Alert.alert("Error", "Failed to get deposit address. Make sure the ENS gateway is running.")
    }
  }, [walletConnect, userTag])

  /** Enter the manual-transfer step with a freshly-generated stealth address.
   *  Same backing call as enterDepositDetail, but no wallet connection is
   *  required — the user sends USDC from any external wallet themselves.
   *
   *  After generating the address, register an `awaiting_funds` deposit
   *  record so the gateway poller will detect the funding Transfer event
   *  and surface it in WalletHistory once funds arrive. The record is
   *  hidden from the UI until then.
   */
  const handleTransferManually = useCallback(async () => {
    setManualIsGenerating(true)
    try {
      // generateDepositAddress returns the freshly-created DepositAddress
      // synchronously — we use the returned value directly to avoid the
      // React closure race where reading state.depositAddress in the next
      // line would still see the OLD reducer state (the SET_DEPOSIT_ADDRESS
      // dispatch hasn't propagated through a render yet).
      const deposit = await walletConnect.generateDepositAddress(userTag)
      // Start tracking immediately so the gateway poll loop is running by
      // the time the user shares the address. If the user never sends
      // anything, the record stays at awaiting_funds (invisible) forever.
      try {
        await walletConnect.trackManualDeposit(deposit.address)
      } catch (trackErr) {
        // Non-fatal — generation succeeded, just log and proceed.
        console.warn("[Manual] trackManualDeposit failed:", trackErr)
      }
      setDepositStep("manual")
    } catch (err) {
      console.error("[Manual] Failed to generate deposit address:", err)
      Alert.alert("Error", "Failed to get deposit address. Make sure the ENS gateway is running.")
    } finally {
      setManualIsGenerating(false)
    }
  }, [walletConnect, userTag])

  const handleRefreshDepositAddress = useCallback(async () => {
    setManualIsGenerating(true)
    try {
      const deposit = await walletConnect.generateDepositAddress(userTag)
      // Same as handleTransferManually — start tracking the new address so
      // the gateway poll loop sees any future Transfer. The previously-
      // generated address is left in awaiting_funds (still invisible, still
      // polled) in case the user already shared it with someone.
      try {
        await walletConnect.trackManualDeposit(deposit.address)
      } catch (trackErr) {
        console.warn("[Manual] trackManualDeposit failed:", trackErr)
      }
    } catch (err) {
      console.error("[Manual] Failed to refresh deposit address:", err)
      Alert.alert("Error", "Failed to refresh deposit address.")
    } finally {
      setManualIsGenerating(false)
    }
  }, [walletConnect, userTag])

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
      token: MOCK_ERC20_ADDRESS,
      chainId: TARGET_CHAIN.id,
      to: address as Address,
    })
  }, [walletConnect.depositAddress])
  // const manualTransferQrPayload = useMemo(() => {
  //   const address = walletConnect.depositAddress?.address
  //   if (!address) return ""
  //   return buildErc20TransferUriWithoutAmount({
  //     token: MAINNET_USDC_ADDRESS,
  //     chainId: MAINNET_CHAIN.id,
  //     to: address as Address,
  //   })
  // }, [walletConnect.depositAddress])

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

  // Auto-navigate to wallet detail when connection status changes to "connected"
  // Only triggers on the transition — not when already connected and navigating back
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

  // The L1 receipt watcher now lives at the WalletConnectContext level so it
  // survives the user closing the WalletHistory dialog mid-deposit.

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
          walletConnect.connectionStatus === "connected" &&
          walletConnect.connectedWalletId === w.id,
        isRecent: false,
      })),
    [walletConnect.connectionStatus, walletConnect.connectedWalletId],
  )

  const handleWalletTap = useCallback(
    async (event: { nativeEvent: { id: string } }) => {
      const wallet = WALLETS.find((w) => w.id === event.nativeEvent.id)
      if (!wallet) return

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

  const handleOtherWalletsTap = useCallback(() => {
    walletConnect.connect()
  }, [walletConnect])

  const handleDepositAddFunds = useCallback(
    async (event: { nativeEvent: { amount: string } }) => {
      // Capture the amount synchronously — the synthetic event is recycled
      // after the handler returns, so reading event.nativeEvent.amount after
      // the await would throw "this synthetic event has been nullified".
      const amount = event.nativeEvent.amount
      try {
        if (selectedExternalWallet) {
          // EIP-681 deeplink path (Coinbase, etc.). No tx hash comes back —
          // the deposit tracker polls /deposit-status by stealth address.
          await walletConnect.sendDepositViaEip681(amount)
          setDepositAmount(amount)
          setDepositTxHash(null)
          setDepositTimestamp(Date.now())
          setViewingDepositAddress(null)
          setDepositStep("history")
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
    [walletConnect, selectedExternalWallet],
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
  }, [setDepositFlowVisible])

  const truncateAddress = (addr: string): string => {
    if (addr.length <= 10) return addr
    return `${addr.slice(0, 4)}...${addr.slice(-4)}`
  }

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

    // Hide `awaiting_funds` records from the WalletHistory screen — those are
    // EIP-681 deposits whose funds have not yet been observed on-chain. They
    // become visible (phase: detecting) once the gateway captures the funding
    // Transfer event. Until then, we fall through to the synthetic in-flight
    // bubble (which shows "Sending…" / "Awaiting signature…" via txStatus).
    const record = lookupKey
      ? storeRecords.find(
          (r) =>
            r.depositAddress.toLowerCase() === lookupKey &&
            r.phase !== "awaiting_funds",
        )
      : null

    if (record) {
      // Group all stored deposits by (walletName, walletAddress) and find the
      // group containing the looked-up record. This lets WalletHistory show
      // every deposit from the same source wallet in one screen.
      // Exclude awaiting_funds records from the grouping so unfunded EIP-681
      // attempts don't show up as siblings of confirmed deposits.
      const visibleRecords = storeRecords.filter((r) => r.phase !== "awaiting_funds")
      const groups = groupDeposits(visibleRecords)
      const group = findGroupForDeposit(groups, record.depositAddress)
      // Render oldest-first so the most recent deposit sits at the bottom
      // of the chat-style WalletHistory list. The grouper returns
      // newest-first; we don't mutate that order, we just project a
      // reversed view here.
      const members = group ? [...group.deposits].reverse() : [record]

      return {
        walletName:
          group?.walletName ?? record.walletName ?? walletConnect.connectedWalletName ?? "Wallet",
        walletAddress: group?.walletAddress
          ? truncateAddress(group.walletAddress)
          : record.walletAddress
            ? truncateAddress(record.walletAddress)
            : truncateAddress(walletConnect.connectedAddress ?? ""),
        walletImageUrl:
          group?.walletImageUrl ??
          record.walletImageUrl ??
          WALLETS.find((w) => w.id === walletConnect.connectedWalletId)?.image_url,
        transactions: members.map(depositRecordToTransaction),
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
                status: walletConnect.txStatus,
                errorMessage: walletConnect.txError ?? undefined,
                bridgePhase: "",
              },
            ]
          })()
        : []

    return {
      walletName: walletConnect.connectedWalletName ?? "Wallet",
      walletAddress: truncateAddress(walletConnect.connectedAddress ?? ""),
      walletImageUrl: WALLETS.find((w) => w.id === walletConnect.connectedWalletId)?.image_url,
      transactions,
    }
  }, [
    viewingDepositAddress,
    storeRecords,
    walletConnect.depositAddress,
    walletConnect.connectedWalletName,
    walletConnect.connectedAddress,
    walletConnect.connectedWalletId,
    walletConnect.txStatus,
    walletConnect.txError,
    depositAmount,
    depositTimestamp,
    depositTxHash,
  ])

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

  // Send flow state
  const [sendStep, setSendStep] = useState<SendStep>("amount")
  const [selectedContact, setSelectedContact] = useState<SelectedContact | null>(null)
  const [enteredAmount, setEnteredAmount] = useState("")
  const [sendError, setSendError] = useState("")
  const [provingStage, setProvingStage] = useState("")
  const [provingElapsed, setProvingElapsed] = useState(0)
  const provingStartRef = useRef<number>(0)
  const provingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Listen to proving progress events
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

  const cards: CardData[] = useMemo(
    () => [
      {
        id: "balance",
        label: "USDC",
        title: `$${parseFloat(totalBalanceUsd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        description: "Available balance",
        step: 1,
        totalSteps: 2,
        titleSize: 48,
      },
      {
        id: "claim-tag",
        label: "zk.money",
        title: "Claim your\nfree @tag",
        description: "Your unique handle for payments",
        step: 2,
        totalSteps: 2,
        hasImage: true,
        imageName: "onboarding-diamond",
        hasGradientBackground: true,
      },
    ],
    [totalBalanceUsd],
  )

  // ─── Contact Transaction History ─────────────────────────────────────────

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

  // ─── Event Handlers ──────────────────────────────────────────────────────

  const handleAddFundsTap = useCallback(() => {
    setSheetVisible(true)
  }, [setSheetVisible])

  const handleSendFundsTap = useCallback(() => {
    setNewPaymentVisible(true)
  }, [])

  const handleNewPaymentBack = useCallback(() => {
    setNewPaymentVisible(false)
  }, [])

  const handleContactTap = useCallback(
    (event: { nativeEvent: { id: string; name: string; tag: string } }) => {
      const { id, name, tag } = event.nativeEvent
      setSelectedContact({ id, name, tag })
      setNewPaymentVisible(false)
      setContactHistoryVisible(true)
    },
    [],
  )

  const handleContactHistoryBack = useCallback(() => {
    setContactHistoryVisible(false)
    setNewPaymentVisible(true)
  }, [])

  const handleContactHistorySend = useCallback(() => {
    setContactHistoryVisible(false)
    setSendStep("amount")
    setEnteredAmount("")
    setSendError("")
    setSendContactVisible(true)
  }, [])

  const handleAmountEntered = useCallback((event: { nativeEvent: { amount: string } }) => {
    const { amount } = event.nativeEvent
    setEnteredAmount(amount)
    setSendStep("confirm")
  }, [])

  const handleSendBack = useCallback(() => {
    if (sendStep === "confirm") {
      setSendStep("amount")
    } else {
      // Back from amount → return to contact payment history
      setSendContactVisible(false)
      setContactHistoryVisible(true)
    }
  }, [sendStep])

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
  }, [refreshTransactions, loadAssets])

  const handleRetry = useCallback(() => {
    setSendStep("confirm")
    setSendError("")
  }, [])

  // ─── Send Execution ──────────────────────────────────────────────────────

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
          `@${selectedContact.tag}.zkmoney has been changed to @${resolveResult.successor}.zkmoney. Please update your contact.`,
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
        error instanceof Error ? error.stack : undefined,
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
    sendToken,
    handleSendDone,
  ])

  // ─── Render ──────────────────────────────────────────────────────────────

  return (
    <View style={styles.container}>
      <NativeHomeView
        style={StyleSheet.absoluteFill}
        cards={cards}
        onProfileTap={() => setProfileVisible(true)}
        onNotificationTap={handleResetApp}
        onAddFundsTap={handleAddFundsTap}
        onSendFundsTap={handleSendFundsTap}
      />

      {!IS_SIMULATOR && (
        <TouchableOpacity
          style={styles.enrollButton}
          onPress={handleEnrollSponsorZk}
          disabled={isEnrolling}
        >
          <Text style={styles.enrollButtonText}>
            {isEnrolling
              ? "Enrolling..."
              : sponsorZkError
                ? "Retry Sponsor ZK"
                : "Enroll Sponsor ZK"}
          </Text>
        </TouchableOpacity>
      )}

      <NativeProfileView
        style={StyleSheet.absoluteFill}
        pointerEvents={profileVisible ? "auto" : "none"}
        visible={profileVisible}
        tag={userTag}
        l2Address={obsidionAccount?.getAddress().toString() ?? ""}
        isEditing={isEditingTag}
        editError={editTagError}
        isRecovering={isRecoveringKey}
        recoveryStatus={recoveryStatus}
        onBack={() => setProfileVisible(false)}
        onEditTag={handleEditTag}
        onRecoverSigningKey={handleRecoverSigningKey}
      />

      <NativeNewPaymentView
        style={StyleSheet.absoluteFill}
        pointerEvents={newPaymentVisible ? "auto" : "none"}
        visible={newPaymentVisible}
        onBack={handleNewPaymentBack}
        onContactTap={handleContactTap}
        onNewContactTap={() => {}}
        onGoToContactsTap={() => {}}
        onPaymentMethodTap={() => {}}
        onDepositTap={() => {
          setDepositStep("connect")
          setDepositAmount("")
          setDepositTxHash(null)
          walletConnect.resetTransaction()
          setNewPaymentVisible(false)
          setDepositFlowVisible(true)
        }}
      />

      <NativeContactPaymentHistoryView
        style={StyleSheet.absoluteFill}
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
        style={StyleSheet.absoluteFill}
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

      <NativeConnectWalletView
        style={StyleSheet.absoluteFill}
        pointerEvents={depositFlowVisible && depositStep === "connect" ? "auto" : "none"}
        visible={depositFlowVisible && depositStep === "connect"}
        wallets={walletsForUI}
        connectionStatus={walletConnect.connectionStatus}
        connectedWalletId={walletConnect.connectedWalletId ?? undefined}
        onWalletTap={handleWalletTap}
        onOtherWalletsTap={handleOtherWalletsTap}
        onTransferManuallyTap={handleTransferManually}
        onBack={() => setDepositFlowVisible(false)}
      />

      <NativeWalletDetailView
        style={StyleSheet.absoluteFill}
        pointerEvents={depositFlowVisible && depositStep === "detail" ? "auto" : "none"}
        visible={depositFlowVisible && depositStep === "detail"}
        walletName={selectedExternalWallet?.name ?? walletConnect.connectedWalletName ?? "Wallet"}
        walletAddress={
          selectedExternalWallet
            ? "" // EIP-681 path: we don't know the user's address until they sign
            : truncateAddress(walletConnect.connectedAddress ?? "")
        }
        walletImageUrl={
          selectedExternalWallet?.image_url ??
          WALLETS.find((w) => w.id === walletConnect.connectedWalletId)?.image_url
        }
        balance={
          walletConnect.balance !== null ? `$${parseFloat(walletConnect.balance).toFixed(4)}` : "—"
        }
        balanceLoading={walletConnect.balanceStatus === "loading"}
        currency="USDC"
        txStatus={walletConnect.txStatus}
        onAddFundsTap={handleDepositAddFunds}
        onAmountChipTap={() => {}}
        onBack={handleDepositBack}
      />

      <NativeWalletHistoryView
        style={StyleSheet.absoluteFill}
        pointerEvents={depositFlowVisible && depositStep === "history" ? "auto" : "none"}
        visible={depositFlowVisible && depositStep === "history"}
        walletName={walletHistoryProps.walletName}
        walletAddress={walletHistoryProps.walletAddress}
        walletImageUrl={walletHistoryProps.walletImageUrl}
        transactions={walletHistoryProps.transactions}
        onDepositAgainTap={handleDepositAgain}
        onWithdrawTap={() => {}}
        onBack={handleDepositBack}
      />

      <NativeManualTransferView
        style={StyleSheet.absoluteFill}
        pointerEvents={depositFlowVisible && depositStep === "manual" ? "auto" : "none"}
        visible={depositFlowVisible && depositStep === "manual"}
        depositAddress={walletConnect.depositAddress?.address ?? ""}
        tokenSymbol="USDC"
        networkName="Ethereum (ERC20)"
        qrPayload={manualTransferQrPayload}
        isGenerating={manualIsGenerating}
        onCopyTap={handleCopyDepositAddress}
        onShareTap={handleShareDepositAddress}
        onRefreshTap={handleRefreshDepositAddress}
        onBack={handleManualBack}
      />
    </View>
  )
}

// ─── Root ────────────────────────────────────────────────────────────────────

// ─── Onboarding ─────────────────────────────────────────────────────────────

const STEPS = ["splash", "page1", "page2", "page3", "login", "createAccount", "claimTag"] as const

function OnboardingFlow({ onComplete }: { onComplete: () => void }) {
  const { createAccount, obsidionAccount, getSecretKey } = useAccountContext()
  const { rollupAddress } = useAztecContext()
  const { setTabBarHidden } = useBottomSheet()
  const [stepIndex, setStepIndex] = useState(0)
  const [isCreating, setIsCreating] = useState(false)
  const [creationStatus, setCreationStatus] = useState("")
  const [creationError, setCreationError] = useState("")
  const [tagInput, setTagInput] = useState("")
  const [tagError, setTagError] = useState("")
  const [isRegistering, setIsRegistering] = useState(false)

  const currentStep = STEPS[stepIndex]

  useEffect(() => {
    setTabBarHidden(true)
    return () => setTabBarHidden(false)
  }, [setTabBarHidden])

  const handleNext = useCallback(() => {
    if (stepIndex < STEPS.length - 1) {
      setStepIndex((i) => i + 1)
    }
  }, [stepIndex])

  const handleSkip = useCallback(() => {
    const createIdx = STEPS.indexOf("createAccount")
    setStepIndex(createIdx)
  }, [])

  const handleCreateAccount = useCallback(async () => {
    if (isCreating) return
    setIsCreating(true)
    setCreationError("")
    setCreationStatus("Creating account...")
    try {
      const account = await createAccount(
        false,
        AUTH_TYPE.WEB_AUTHN,
        setCreationStatus,
        "Mobile Account",
      )
      if (account) {
        // App Attest: generate key and attest during account creation
        try {
          const tagAttestService = new TagAttestService()
          await tagAttestService.attestForAccount(account.getAddress().toString(), ENS_GATEWAY_URL)
        } catch (err) {
          console.warn("[TagAttest] attestation failed:", err)
          // Non-fatal — app works without attestation
        }

        const claimIdx = STEPS.indexOf("claimTag")
        setStepIndex(claimIdx)
      }
    } catch (err) {
      setCreationError(err instanceof Error ? err.message : "Account creation failed")
    } finally {
      setIsCreating(false)
    }
  }, [isCreating, createAccount])

  const handleMaybeLater = useCallback(async () => {
    setIsRegistering(true)
    setCreationStatus("Assigning your tag...")
    try {
      const secretKey = await getSecretKey()
      const l2Address = obsidionAccount?.getAddress().toString() ?? ""
      if (secretKey && l2Address) {
        const tagService = new TagService(ENS_GATEWAY_URL)
        const maxRetries = 5
        for (let i = 0; i < maxRetries; i++) {
          const words = generate({ exactly: 2, minLength: 3, maxLength: 6 }) as string[]
          const randomTag = words.join("-")
          const lookup = await tagService.lookupTag(randomTag)
          if (lookup.exists) continue
          const { signature, taggingPubKey } = await signTagRegistration(
            secretKey,
            randomTag,
            l2Address,
          )

          const tagAttestService = new TagAttestService()
          const msgHash = computeRegisterMessage(randomTag, l2Address, taggingPubKey)
          const { attestAssertion, attestKeyId } = await tagAttestService
            .generateTagAssertion(Buffer.from(msgHash))
            .catch(() => ({}) as { attestAssertion?: string; attestKeyId?: string })

          // Derive stealth keys + signature for L1 deposits
          const stealth = deriveStealthKeys(secretKey.toBigInt())
          const viewingKeyNode = extractViewingKeyNode(stealth.viewingPrivateKey)
          const xpriv = viewingKeyNode.privateExtendedKey
          const msgHashStealth = computeRegistrationMessageHash(
            randomTag,
            stealth.spendingPublicKey,
            l2Address,
            xpriv,
          )
          const stealthSig = signWithSecp256k1(
            stealth.spendingPrivateKey,
            msgHashStealth,
            stealth.spendingPublicKey,
          )
          const stealthKeys = {
            spendingPublicKey: stealth.spendingPublicKey,
            viewingKeyNodeXpriv: xpriv,
            stealthSignature: stealthSig,
          }
          assert(stealthKeys, "Stealth keys not derived")
          assert(attestAssertion, "Tagging public key not derived")

          await tagService.registerTag(
            randomTag,
            l2Address,
            taggingPubKey,
            rollupAddress ?? "",
            signature,
            attestAssertion,
            attestKeyId,
            stealthKeys,
          )

          break
        }
      }
    } catch (err) {
      console.warn("[handleMaybeLater] auto-tag failed:", err instanceof Error ? err.message : err)
    } finally {
      setIsRegistering(false)
      setCreationStatus("")
    }
    onComplete()
  }, [onComplete, getSecretKey, obsidionAccount])

  const handleTagInputChanged = useCallback((event: { nativeEvent: { text: string } }) => {
    setTagInput(event.nativeEvent.text)
    setTagError("")
  }, [])

  const handleClaimTag = useCallback(
    async (event: { nativeEvent: { tag: string } }) => {
      const tag = event.nativeEvent.tag
      setIsRegistering(true)
      setTagError("")
      try {
        const tagService = new TagService(ENS_GATEWAY_URL)
        const lookup = await tagService.lookupTag(tag)
        if (lookup.exists) {
          setTagError("Tag already taken, try another")
          return
        }

        const secretKey = await getSecretKey()
        if (!secretKey) throw new Error("Secret key not available")

        const l2Address = obsidionAccount?.getAddress().toString() ?? ""

        const { signature, taggingPubKey } = await signTagRegistration(secretKey, tag, l2Address)

        const tagAttestService = new TagAttestService()
        const msgHash = computeRegisterMessage(tag, l2Address, taggingPubKey)
        const { attestAssertion, attestKeyId } = await tagAttestService
          .generateTagAssertion(Buffer.from(msgHash))
          .catch(() => ({}) as { attestAssertion?: string; attestKeyId?: string })

        // Derive stealth keys + signature for L1 deposits
        const stealth = deriveStealthKeys(secretKey.toBigInt())
        const viewingKeyNode = extractViewingKeyNode(stealth.viewingPrivateKey)
        const xpriv = viewingKeyNode.privateExtendedKey
        const msgHashStealth = computeRegistrationMessageHash(
          tag,
          stealth.spendingPublicKey,
          l2Address,
          xpriv,
        )
        const stealthSig = signWithSecp256k1(
          stealth.spendingPrivateKey,
          msgHashStealth,
          stealth.spendingPublicKey,
        )
        const stealthKeys = {
          spendingPublicKey: stealth.spendingPublicKey,
          viewingKeyNodeXpriv: xpriv,
          stealthSignature: stealthSig,
        }
        assert(stealthKeys, "Stealth keys not derived")

        await tagService.registerTag(
          tag,
          l2Address,
          taggingPubKey,
          rollupAddress ?? "",
          signature,
          attestAssertion,
          attestKeyId,
          stealthKeys,
        )

        // Success — dismiss onboarding
        onComplete()
      } catch (err) {
        setTagError(err instanceof Error ? err.message : "Registration failed")
      } finally {
        setIsRegistering(false)
      }
    },
    [obsidionAccount, onComplete, getSecretKey],
  )

  return (
    <NativeOnboardingView
      style={StyleSheet.absoluteFill}
      step={currentStep}
      isCreating={isCreating}
      creationStatus={creationStatus}
      creationError={creationError}
      tagInput={tagInput}
      tagError={tagError}
      isRegistering={isRegistering}
      onNext={handleNext}
      onSkip={handleSkip}
      onCreateAccount={handleCreateAccount}
      onClaimTag={handleClaimTag}
      onTagInputChanged={handleTagInputChanged}
      onMaybeLater={handleMaybeLater}
    />
  )
}

// ─── Root ────────────────────────────────────────────────────────────────────

export default function HomeTab() {
  const { accountExists, obsidionAccount } = useAccountContext()
  const [onboardingDone, setOnboardingDone] = useState(false)
  const inOnboarding = useRef(false)

  // Still loading account state
  if (accountExists === undefined) {
    return null
  }

  // Latch: once we see no account, stay in onboarding until onComplete
  if (accountExists === false && !onboardingDone) {
    inOnboarding.current = true
  }

  if (inOnboarding.current && !onboardingDone) {
    return <OnboardingFlow onComplete={() => setOnboardingDone(true)} />
  }

  // Account exists but account object still loading
  if (!obsidionAccount) {
    return null
  }

  return <HomeWithAccount />
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#070908",
  },
  enrollButton: {
    position: "absolute",
    bottom: 90,
    alignSelf: "center",
    backgroundColor: "#5b5fc7",
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 12,
  },
  enrollButtonText: {
    color: "#fff",
    fontSize: 14,
    fontWeight: "600",
  },
})
