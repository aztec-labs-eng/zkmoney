import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, StyleSheet, Alert, Share, Linking } from "react-native"
import { useNavigation, useFocusEffect } from "expo-router"
import * as Clipboard from "expo-clipboard"
import type { Address } from "viem"
import {
  useAccountContext,
  useTransactions,
  Transaction,
  TokenTransaction,
  FaucetTransaction,
} from "@obsidion/front-core"
import {
  NativeActivityView,
  NativeManualTransferView,
  NativeTxDetailView,
  type ActivityFilter,
  type HomeTransactionKind,
  type NativeHomeTransactionDTO,
  type NativeTxDetailDTO,
} from "../../modules/native-ui"
import { truncateMiddle } from "@/utils/helpers"
import { asyncStorageAdapter } from "../../src/platform"
import { bridgePhaseSubline, buildBridgeTxDetailDTO } from "../../src/platform/bridge"
import {
  ActivityFeed,
  DepositStorage,
  DepositTrackingService,
  type DepositRecord,
  type ActivityItem,
  registerAwaitingFundsDeposit,
  WithdrawalStorage,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { useWalletConnect } from "../../src/contexts/WalletConnectContext"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { getL1TokenAddress, TARGET_CHAIN } from "../../src/wallet/config"
import { buildErc20TransferUriWithoutAmount } from "../../src/wallet/eip681"
import { ENS_GATEWAY_URL } from "../../src/config"
import { useContactsDirectory } from "../../src/hooks/useContactsDirectory"

/**
 * Resolve a counterparty field to a display string for the activity feed.
 *
 * `value` is either an L2 address (sends always carry the address; receives
 * sometimes do, for non-XMTP paths) or a tag (XMTP receives carry the
 * resolved tag directly in `tx.from`). Tags never start with `0x`, so the
 * prefix check cleanly partitions the two cases without needing a regex —
 * viem's `isAddress` validates 40-hex ETH addresses, which is the wrong
 * width for the 64-hex Aztec L2 case.
 *
 * The optional `resolveTag` callback consults `ContactStorage`; if a tag is
 * found, it replaces the truncated address. Tag-shaped inputs pass through
 * unchanged regardless of the resolver.
 */
export type CounterpartyResolver = (address: string) => string | undefined

function resolveCounterparty(
  value: string | undefined,
  resolveTag?: CounterpartyResolver,
): string {
  if (!value) return "Unknown"
  if (!value.startsWith("0x")) return value
  return resolveTag?.(value) ?? truncateMiddle(value, 15)
}

function isTokenOrFaucetTx(tx: Transaction): tx is TokenTransaction | FaucetTransaction {
  return "token" in tx && tx.token != null
}

function formatFiat(amount: number, price: number, sign: "+" | "-"): string {
  const fiat = Math.abs(amount * price)
  return `${sign}$${fiat.toFixed(2)}`
}

const BRIDGE_TERMINAL_FLASH_MS = 1500

const IN_FLIGHT_DEPOSIT_PHASES = new Set<DepositRecord["phase"]>([
  "l1_pending",
  "detecting",
  "sweeping",
  "claiming",
  "stalled",
])

const IN_FLIGHT_WITHDRAWAL_PHASES = new Set<WithdrawalRecord["phase"]>([
  "submitting",
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
])

type BridgeRecord = DepositRecord | WithdrawalRecord

function isTerminalBridgePhase(phase: BridgeRecord["phase"]): phase is "done" | "failed" {
  return phase === "done" || phase === "failed"
}

function bridgeRecordId(record: BridgeRecord): string {
  return "depositAddress" in record ? record.depositAddress : record.l2TxHash ?? record.localId
}

function terminalPhaseLabel(phase: "done" | "failed"): string {
  return phase === "done" ? "Complete" : "Failed"
}

function isInFlightBridgeRecord(
  record: BridgeRecord,
  now: number,
  inFlightPhases: ReadonlySet<BridgeRecord["phase"]>,
): boolean {
  if (inFlightPhases.has(record.phase)) return true
  if (!isTerminalBridgePhase(record.phase)) return false
  if (record.endTime == null) {
    console.warn("[Bridge] Terminal bridge record missing endTime:", {
      id: bridgeRecordId(record),
      phase: record.phase,
    })
    return false
  }
  return now - record.endTime < BRIDGE_TERMINAL_FLASH_MS
}

function terminalFlashKey(record: BridgeRecord): string | null {
  if (!isTerminalBridgePhase(record.phase) || record.endTime == null) return null
  return `${"depositAddress" in record ? "deposit" : "withdrawal"}:${bridgeRecordId(record)}:${
    record.phase
  }:${record.endTime}`
}

export function useBridgeTerminalFlashTick(
  deposits: DepositRecord[],
  withdrawals: WithdrawalRecord[],
): number {
  const [tick, setTick] = useState(0)
  const scheduledKeysRef = useRef<Set<string>>(new Set())
  const timeoutsRef = useRef<ReturnType<typeof setTimeout>[]>([])

  useEffect(() => {
    const now = Date.now()
    const scheduleRecord = (record: BridgeRecord) => {
      const key = terminalFlashKey(record)
      if (!key || scheduledKeysRef.current.has(key) || record.endTime == null) return

      const remainingMs = BRIDGE_TERMINAL_FLASH_MS - (now - record.endTime)
      if (remainingMs <= 0) return

      scheduledKeysRef.current.add(key)
      const timeout = setTimeout(() => {
        setTick((value) => value + 1)
      }, remainingMs)
      timeoutsRef.current.push(timeout)
    }

    deposits.forEach(scheduleRecord)
    withdrawals.forEach(scheduleRecord)
  }, [deposits, withdrawals])

  useEffect(() => {
    return () => {
      timeoutsRef.current.forEach((timeout) => clearTimeout(timeout))
      timeoutsRef.current = []
      scheduledKeysRef.current.clear()
    }
  }, [])

  return tick
}

function applyBridgeInFlightState(
  rows: NativeHomeTransactionDTO[],
  inFlightRows: NativeHomeTransactionDTO[],
): NativeHomeTransactionDTO[] {
  const inFlightById = new Map(inFlightRows.map((row) => [row.id, row]))
  return rows.map((row) => inFlightById.get(row.id) ?? row)
}

export function transformTransactions(
  transactions: Transaction[],
  resolveTag?: CounterpartyResolver,
): NativeHomeTransactionDTO[] {
  return transactions.filter(isTokenOrFaucetTx).map((tx) => {
    const isSend = tx.action === "send"
    const isFaucet = tx.action === "faucet"
    const toAddress: string | undefined =
      isSend && "to" in tx && typeof tx.to === "string" ? tx.to : undefined
    const fromAddress: string | undefined =
      !isSend && "from" in tx && typeof tx.from === "string" ? tx.from : undefined

    const kind: HomeTransactionKind = isSend ? "sent" : "received"
    const counterparty = isFaucet
      ? "Faucet drip"
      : isSend
      ? resolveCounterparty(toAddress, resolveTag)
      : resolveCounterparty(fromAddress, resolveTag)

    // Receive + faucet rows render the token amount directly (`+100 USDC`)
    // because the receive pipeline doesn't (yet) populate `tx.token.price`,
    // and a fiat-formatted `+$0.00` row reads like a bug. Send rows keep
    // the existing fiat format — `tokenService.sendToken` records the
    // current price on the outgoing row, so fiat is meaningful there.
    const amountFormatted = isSend
      ? formatFiat(tx.token.amount, tx.token.price, "-")
      : `+${tx.token.amount} ${tx.token.symbol}`

    return {
      id: tx.txHash || tx.queueId || String(tx.timestamp),
      counterparty,
      timestampMs: tx.timestamp,
      amountFormatted,
      kind,
      pending: tx.status === "pending",
    }
  })
}

export function transformInFlightDeposits(
  deposits: DepositRecord[],
  now: number,
): NativeHomeTransactionDTO[] {
  return deposits
    .filter((d) => isInFlightBridgeRecord(d, now, IN_FLIGHT_DEPOSIT_PHASES))
    .map((d) => {
      const amountNumber = Number(d.amount)
      const amount = Number.isFinite(amountNumber) ? amountNumber : 0
      return {
        id: d.depositAddress,
        counterparty: "Stealth deposit",
        timestampMs: d.startTime,
        amountFormatted: formatFiat(amount, 1, "+"),
        kind: "deposit" as const,
        pending: true,
        phaseLabel: isTerminalBridgePhase(d.phase)
          ? terminalPhaseLabel(d.phase)
          : bridgePhaseSubline(d.phase),
      }
    })
    .sort((a, b) => b.timestampMs - a.timestampMs)
}

export function transformDeposits(deposits: DepositRecord[]): NativeHomeTransactionDTO[] {
  return deposits.map((d) => {
    const isPending = d.phase !== "done" && d.phase !== "failed"
    const amountNumber = Number(d.amount)
    const amount = Number.isFinite(amountNumber) ? amountNumber : 0
    return {
      id: d.depositAddress,
      counterparty: "Stealth deposit",
      timestampMs: d.startTime,
      amountFormatted: formatFiat(amount, 1, "+"),
      kind: "deposit",
      pending: isPending,
    }
  })
}

export function transformInFlightWithdrawals(
  withdrawals: WithdrawalRecord[],
  now: number,
): NativeHomeTransactionDTO[] {
  return withdrawals
    .filter((w) => isInFlightBridgeRecord(w, now, IN_FLIGHT_WITHDRAWAL_PHASES))
    .map((w) => {
      const amountNumber = Number(w.amount)
      const amount = Number.isFinite(amountNumber) ? amountNumber : 0
      const recipientLabel = w.recipientAlias ?? truncateMiddle(w.recipient, 15)
      return {
        id: w.l2TxHash ?? w.localId,
        counterparty: recipientLabel,
        timestampMs: w.startTime,
        amountFormatted: formatFiat(amount, 1, "-"),
        kind: "withdraw" as const,
        pending: true,
        phaseLabel: isTerminalBridgePhase(w.phase)
          ? terminalPhaseLabel(w.phase)
          : bridgePhaseSubline(w.phase),
        avatar: { type: "brandGradientIcon" as const, name: "arrow.up" },
      }
    })
    .sort((a, b) => b.timestampMs - a.timestampMs)
}

export function transformWithdrawals(withdrawals: WithdrawalRecord[]): NativeHomeTransactionDTO[] {
  return withdrawals.map((w) => {
    const isPending = w.phase !== "done" && w.phase !== "failed"
    const amountNumber = Number(w.amount)
    const amount = Number.isFinite(amountNumber) ? amountNumber : 0
    const recipientLabel = w.recipientAlias ?? truncateMiddle(w.recipient, 15)
    return {
      id: w.l2TxHash ?? w.localId,
      counterparty: recipientLabel,
      timestampMs: w.startTime,
      amountFormatted: formatFiat(amount, 1, "-"),
      kind: "withdraw",
      pending: isPending,
      avatar: { type: "brandGradientIcon", name: "arrow.up" },
    }
  })
}

function buildTxDetailDTO(tx: NativeHomeTransactionDTO): NativeTxDetailDTO {
  const kindMap: Record<HomeTransactionKind, NativeTxDetailDTO["kind"]> = {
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
    transactionId: tx.pending ? "Pending" : truncateMiddle(tx.id, 12),
    state: tx.pending
      ? { kind: "pending", progress: 0.3, timeRemaining: "3 minutes remaining..." }
      : { kind: "completed" },
    steps: [],
  }
}

const depositStore = DepositStorage.get(asyncStorageAdapter)
const withdrawalStore = WithdrawalStorage.get(asyncStorageAdapter)
const activityFeed = ActivityFeed.get(depositStore, withdrawalStore)

export default function ActivityTab() {
  const { obsidionAccount } = useAccountContext()
  const { transactions } = useTransactions(obsidionAccount)
  const navigation = useNavigation()
  const walletConnect = useWalletConnect()
  useBottomSheet()

  const { lookupByAddress } = useContactsDirectory()
  const resolveTag = useCallback(
    (addr: string) => lookupByAddress(addr)?.tag,
    [lookupByAddress],
  )

  const [deposits, setDeposits] = useState<DepositRecord[]>(() => depositStore.list())
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>(() => withdrawalStore.list())
  const [feedItems, setFeedItems] = useState<ActivityItem[]>(() => activityFeed.list())
  const [activeFilter, setActiveFilter] = useState<ActivityFilter | null>(null)
  const [selectedTx, setSelectedTx] = useState<NativeTxDetailDTO | null>(null)

  useEffect(() => {
    let cancelled = false
    void depositStore.load().then(() => {
      if (!cancelled) setDeposits(depositStore.list())
    })
    const unsubscribe = depositStore.onListChanged((records) => {
      if (!cancelled) setDeposits(records)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void withdrawalStore.load().then(() => {
      if (!cancelled) setWithdrawals(withdrawalStore.list())
    })
    const unsubscribe = withdrawalStore.onListChanged((records) => {
      if (!cancelled) setWithdrawals(records)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    setFeedItems(activityFeed.list())
    const unsubscribe = activityFeed.onChanged((items) => setFeedItems(items))
    return () => {
      unsubscribe()
    }
  }, [])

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

  const visibleDeposits = useMemo(
    () => deposits.filter((d) => d.phase !== "awaiting_funds" && d.phase !== "expired"),
    [deposits],
  )
  const terminalFlashTick = useBridgeTerminalFlashTick(visibleDeposits, withdrawals)

  const mergedTransactions = useMemo(() => {
    const now = Date.now()
    const inFlightDeposits = transformInFlightDeposits(visibleDeposits, now)
    const inFlightWithdrawals = transformInFlightWithdrawals(withdrawals, now)
    return [
      ...transformTransactions(transactions, resolveTag),
      ...applyBridgeInFlightState(transformDeposits(visibleDeposits), inFlightDeposits),
      ...applyBridgeInFlightState(transformWithdrawals(withdrawals), inFlightWithdrawals),
    ]
  }, [transactions, visibleDeposits, withdrawals, terminalFlashTick, resolveTag])

  const nativeTransactions = useMemo(() => JSON.stringify(mergedTransactions), [mergedTransactions])

  const selectedTxJson = useMemo(() => (selectedTx ? JSON.stringify(selectedTx) : ""), [selectedTx])

  // ── Manual transfer overlay ───────────────────────────────────────────

  const [showManualTransfer, setShowManualTransfer] = useState(false)
  const [manualIsGenerating, setManualIsGenerating] = useState(false)

  const manualTransferQrPayload = useMemo(() => {
    const address = walletConnect.depositAddress?.address
    if (!address) return ""
    return buildErc20TransferUriWithoutAmount({
      token: getL1TokenAddress(),
      chainId: TARGET_CHAIN.id,
      to: address as Address,
    })
  }, [walletConnect.depositAddress])

  // ── Callbacks ─────────────────────────────────────────────────────────

  const handleBack = useCallback(() => {
    navigation.navigate("index" as never)
  }, [navigation])

  const handleTransactionTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id

      const deposit = deposits.find((d) => d.depositAddress.toLowerCase() === id.toLowerCase())
      if (deposit) {
        setSelectedTx(buildBridgeTxDetailDTO({ kind: "deposit", record: deposit }))
        return
      }
      const withdrawal = withdrawals.find((w) => (w.l2TxHash ?? w.localId) === id)
      if (withdrawal) {
        setSelectedTx(buildBridgeTxDetailDTO({ kind: "withdrawal", record: withdrawal }))
        return
      }

      // Token/faucet transfer rows open the new TxDetail overlay.
      const tx = mergedTransactions.find((t) => t.id === id)
      if (tx) {
        setSelectedTx(buildTxDetailDTO(tx))
      }
    },
    [deposits, withdrawals, mergedTransactions],
  )

  const handleFilterChange = useCallback(
    (event: { nativeEvent: { filter: ActivityFilter | null } }) => {
      setActiveFilter(event.nativeEvent.filter)
    },
    [],
  )

  const handleTxDetailClose = useCallback(() => {
    setSelectedTx(null)
  }, [])

  const handleOpenExplorer = useCallback((event: { nativeEvent: { url: string } }) => {
    void Linking.openURL(event.nativeEvent.url).catch((err) => {
      console.warn("[Activity] open explorer failed:", err)
    })
  }, [])

  useFocusEffect(
    useCallback(() => {
      return () => {
        setSelectedTx(null)
      }
    }, []),
  )

  const handleManualBack = useCallback(() => {
    setShowManualTransfer(false)
  }, [])

  const handleCopyDepositAddress = useCallback(async () => {
    const address = walletConnect.depositAddress?.address
    if (!address) return
    try {
      await Clipboard.setStringAsync(address)
    } catch (err) {
      console.warn("[Activity] Clipboard copy failed:", err)
    }
  }, [walletConnect.depositAddress])

  const handleShareDepositAddress = useCallback(async () => {
    if (!manualTransferQrPayload) return
    try {
      await Share.share({ message: manualTransferQrPayload })
    } catch (err) {
      console.warn("[Activity] Share failed:", err)
    }
  }, [manualTransferQrPayload])

  const handleRefreshDepositAddress = useCallback(async () => {
    setManualIsGenerating(true)
    try {
      const deposit = await walletConnect.generateDepositAddress(userTag)
      try {
        await registerAwaitingFundsDeposit({
          stealthAddress: deposit.address,
          l1ChainId: TARGET_CHAIN.id,
          storage: DepositStorage.get(asyncStorageAdapter),
          tracker: DepositTrackingService.get(),
        })
      } catch (err) {
        console.warn("[Activity] registerAwaitingFundsDeposit failed:", err)
      }
    } catch (err) {
      console.error("[Activity] Failed to refresh deposit address:", err)
      Alert.alert("Error", "Failed to refresh deposit address.")
    } finally {
      setManualIsGenerating(false)
    }
  }, [walletConnect, userTag])

  const showTxDetail = selectedTx !== null

  return (
    <View style={{ flex: 1 }}>
      <NativeActivityView
        style={StyleSheet.absoluteFill}
        transactions={nativeTransactions}
        activeFilter={activeFilter}
        onBack={handleBack}
        onFilterChange={handleFilterChange}
        onTransactionTap={handleTransactionTap}
      />

      <NativeManualTransferView
        style={StyleSheet.absoluteFill}
        pointerEvents={showManualTransfer ? "auto" : "none"}
        visible={showManualTransfer}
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

      <NativeTxDetailView
        style={StyleSheet.absoluteFill}
        pointerEvents={showTxDetail ? "auto" : "none"}
        detail={selectedTxJson}
        onClose={handleTxDetailClose}
        onOpenExplorer={handleOpenExplorer}
      />
    </View>
  )
}
