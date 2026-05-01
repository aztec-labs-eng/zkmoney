import React, { useCallback, useEffect, useMemo, useState } from "react"
import { View, StyleSheet, Alert, Share } from "react-native"
import { useNavigation, useFocusEffect } from "expo-router"
import * as Clipboard from "expo-clipboard"
import type { Address } from "viem"
import {
  useAccountContext,
  useTransactions,
  usePendingTxList,
  Transaction,
  TokenTransaction,
  FaucetTransaction,
  CANCEL_VISIBLE_THRESHOLD_MS,
  SPEEDUP_VISIBLE_THRESHOLD_MS,
  TxLifecycleService,
} from "@obsidion/front-core"
import type { PendingTxRecord, ObsidionWallet } from "@obsidion/sdk"
import { QueueStatus } from "@obsidion/sdk"
import { useTxStageFeed } from "../../src/hooks/useTxStageFeed"
import { ProvingStage } from "@obsidion/proving-progress"
import { useAztecContext } from "@obsidion/front-core"
import { useActivityRowRemediation } from "../../src/hooks/useActivityRowRemediation"
import {
  NativeActivityView,
  NativeWalletHistoryView,
  NativeManualTransferView,
  NativeTxDetailView,
  type ActivityFilter,
  type HomeTransactionKind,
  type NativeHomeTransactionDTO,
  type NativeTxDetailDTO,
} from "../../modules/native-ui"
import { truncateMiddle } from "@/utils/helpers"
import { asyncStorageAdapter } from "../../src/platform"
import {
  BridgeActivityFeed,
  type BridgeItem,
  DepositStorage,
  type DepositRecord,
  DepositTrackingService,
  registerAwaitingFundsDeposit,
  WithdrawalStorage,
  type WithdrawalRecord,
  PendingTxStore,
} from "@obsidion/front-core"
import { buildWalletHistoryProps } from "../../src/platform/bridge/walletHistoryProps"
import { useWalletConnect } from "../../src/contexts/WalletConnectContext"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { WALLETS } from "../../src/wallet/wallets"
import { getL1TokenAddress, TARGET_CHAIN } from "../../src/wallet/config"
import { buildErc20TransferUriWithoutAmount } from "../../src/wallet/eip681"
import { ENS_GATEWAY_URL } from "../../src/config"

const ADDRESS_TO_NAME: Record<string, string> = {
  "0x15b7a9a3d3685e053bffec6bd35dfeb4beb2616831a8e93b65c0493bcb5b4138": "Maria Teixeira",
  "0x2cb424c9829710e462cbfe9b65e168be6d88eda507dd3e8a1b38b56f4df3cb12": "Theo",
  "0x0827e1c11d75d31bcc3bd290573a496516a527a1ca8313f05c32340f9a64d2ff": "Niall",
}

function resolveLabel(address: string | undefined, fallback: string): string {
  if (!address) return fallback
  return ADDRESS_TO_NAME[address] ?? truncateMiddle(address, 15)
}

function isTokenOrFaucetTx(tx: Transaction): tx is TokenTransaction | FaucetTransaction {
  return "token" in tx && tx.token != null
}

function formatFiat(amount: number, price: number, sign: "+" | "-"): string {
  const fiat = Math.abs(amount * price)
  return `${sign}$${fiat.toFixed(2)}`
}

/**
 * Compute the per-row threshold flags from `submittedAt`.
 *
 * `canShowCancel = !terminal && pendingTxStoreHasRecord && (now - submittedAt) >= CANCEL_VISIBLE_THRESHOLD_MS`
 * `canShowSpeedUp = !terminal && pendingTxStoreHasRecord && (now - submittedAt) >= SPEEDUP_VISIBLE_THRESHOLD_MS`
 *
 * The `pendingTxStoreHasRecord` check naturally handles the TTL-eviction
 * carve-out (plan line 1310) — once the encrypted pending record is gone,
 * the row's construction inputs are unrecoverable so both Cancel and Speed
 * Up must hide regardless of what `TransactionStorage` still shows.
 */
function computeRowVisibilityFlags(args: {
  pending: boolean
  submittedAtMs: number
  hasPendingRecord: boolean
  now: number
}): { canShowCancel: boolean; canShowSpeedUp: boolean } {
  if (!args.pending || !args.hasPendingRecord) {
    return { canShowCancel: false, canShowSpeedUp: false }
  }
  const elapsed = args.now - args.submittedAtMs
  return {
    canShowCancel: elapsed >= CANCEL_VISIBLE_THRESHOLD_MS,
    canShowSpeedUp: elapsed >= SPEEDUP_VISIBLE_THRESHOLD_MS,
  }
}

export function transformTransactions(
  transactions: Transaction[],
  opts: {
    pendingTxHashes: ReadonlySet<string>
    /** H1 (cancel-tx review): per-hash pending record map so threshold math
     *  uses `pendingRecord.submittedAt` (node-submit time) instead of
     *  `tx.startTime` (user-tap time). Falls back to `tx.startTime` only
     *  when no pending record exists. */
    pendingRecordsByHash?: ReadonlyMap<string, PendingTxRecord>
    now: number
  } = {
    pendingTxHashes: new Set(),
    pendingRecordsByHash: new Map(),
    now: Date.now(),
  },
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
        ? resolveLabel(toAddress, "Unknown")
        : resolveLabel(fromAddress, "Unknown")

    const pending = tx.status === "pending"
    const txHashKey = (tx.txHash ?? "").toLowerCase()
    const pendingRecord = opts.pendingRecordsByHash?.get(txHashKey)
    // H1: prefer the pending record's `submittedAt` (set immediately after
    // node.sendTx returns) over the row's `startTime` (set when the user
    // first taps Confirm). On long-prove paths the gap between the two
    // can exceed 30s, which would otherwise allow Speed Up to appear
    // immediately on submit.
    const submittedAtMs =
      pendingRecord?.submittedAt ?? tx.startTime ?? tx.timestamp
    const hasPendingRecord =
      txHashKey.length > 0 && opts.pendingTxHashes.has(txHashKey)
    const flags = computeRowVisibilityFlags({
      pending,
      submittedAtMs,
      hasPendingRecord,
      now: opts.now,
    })

    return {
      id: tx.txHash || tx.queueId || String(tx.timestamp),
      counterparty,
      timestampMs: tx.timestamp,
      amountFormatted: formatFiat(tx.token.amount, tx.token.price, isSend ? "-" : "+"),
      kind,
      pending,
      legKind: tx.kind ?? "send",
      canShowCancel: flags.canShowCancel,
      canShowSpeedUp: flags.canShowSpeedUp,
      // U1+U5: synth-row identifying fields. `queueId` survives the synth →
      // real-hash patch transition; the mount gate uses it as a stable key
      // for the detail sheet.
      queueId: tx.queueId,
      operationId: tx.operationId,
      detailedStatus: tx.detailedStatus,
      // U3: pre-derived high-level pill, forwarded onto the detail DTO.
      // Race-terminal state is layered in by the remediation hook.
      highLevelStatus: deriveHighLevelStatus({
        detailedStatus: tx.detailedStatus,
        legacyStatus: tx.status,
      }),
    }
  })
}

/**
 * U3 (async-send pill): map the row's `detailedStatus` (and the optional race
 * terminal state from the remediation hook) to the high-level pill string the
 * detail sheet renders. Pure projection — derived once and forwarded; the
 * sheet does not own derivation. See plan lines 169-182.
 */
function deriveHighLevelStatus(args: {
  detailedStatus: string | undefined
  legacyStatus: "pending" | "success" | "failed"
}): "pending" | "successful" | "failed" | "cancelled" | "replaced" {
  switch (args.detailedStatus) {
    case QueueStatus.SUCCESS:
      return "successful"
    case QueueStatus.FAILED:
      return "failed"
    case QueueStatus.CANCELLED:
      return "cancelled"
    case QueueStatus.REPLACED:
      return "replaced"
    case QueueStatus.PENDING:
    case QueueStatus.INITIALIZING:
    case QueueStatus.SIGNING:
    case QueueStatus.SIMULATING:
    case QueueStatus.PROVING:
    case QueueStatus.MINING:
    case QueueStatus.SENDING:
      return "pending"
    default:
      // Fallback for legacy rows with no `detailedStatus`.
      if (args.legacyStatus === "success") return "successful"
      if (args.legacyStatus === "failed") return "failed"
      return "pending"
  }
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

export function transformWithdrawals(
  withdrawals: WithdrawalRecord[],
): NativeHomeTransactionDTO[] {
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

function buildTxDetailDTO(
  tx: NativeHomeTransactionDTO,
  remediation?: NativeTxDetailDTO["remediation"],
): NativeTxDetailDTO {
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
    // C3 (cancel-tx review): preserve the row's per-tx visibility flags +
    // leg classification on the detail DTO so the SwiftUI sheet's Cancel /
    // Speed Up affordances render. `remediation` mirrors the
    // `useActivityRowRemediation` hook output.
    leg: tx.legKind,
    canShowCancel: tx.canShowCancel,
    canShowSpeedUp: tx.canShowSpeedUp,
    remediation,
    // U1+U5: forward synth-row identifying fields so the detail sheet mount
    // gate keeps the sheet open for pre-submit rows (txHash === "").
    queueId: tx.queueId,
    operationId: tx.operationId,
    // U3: high-level pill string. Race-terminal state (`mined-as-replacement`
    // / `cancelled-local`) is layered onto this in `TxDetailWithRemediation`
    // because that information lives in the remediation hook.
    highLevelStatus: tx.highLevelStatus,
  }
}

const depositStore = DepositStorage.get(asyncStorageAdapter)
const withdrawalStore = WithdrawalStorage.get(asyncStorageAdapter)
const bridgeFeed = BridgeActivityFeed.get(depositStore, withdrawalStore)

/**
 * Best-effort lookup of the wallet's already-constructed `PendingTxStore`
 * singleton. The store is created in `app/_layout.tsx` during boot; if we
 * reach activity before that completes (e.g. during a hot reload race) we
 * return `undefined` and the row visibility flags fall back to `false`.
 */
function getPendingTxStoreSingletonOrUndefined() {
  try {
    return PendingTxStore.get()
  } catch {
    return undefined
  }
}

/**
 * U2 (stage feed): build the four-row stage timeline for the detail sheet.
 *
 * Each stage row carries `"upcoming" | "active" | "done"` per the existing
 * `NativeTxDetailStepDTO` schema. Plan rules (lines 240-243):
 *  - For pre-submit cancelled rows: stages reached are `done`; the in-progress
 *    stage at cancel is also `done` (the prove kept running, the result was
 *    discarded). The pill says "Cancelled" — that's the source of truth.
 *  - For mined-as-replacement (Speed-Up): all four `done`; pill = "Replaced".
 *  - For failed: stages reached are `done`; the failing stage's status is
 *    `done` too; pill = "Failed".
 *  - For successful: all four `done`; pill = "Successful".
 */
function buildStageSteps(args: {
  snapshot: { stage: ProvingStage | null; completed: Record<ProvingStage, boolean> }
  highLevel?: "pending" | "successful" | "failed" | "cancelled" | "replaced"
}): Array<{ label: string; status: "done" | "active" | "upcoming" }> {
  const STAGES: ReadonlyArray<{ stage: ProvingStage; label: string }> = [
    { stage: ProvingStage.Simulating, label: "Simulating" },
    { stage: ProvingStage.Witgen, label: "Generating witness" },
    { stage: ProvingStage.Proving, label: "Proving" },
    { stage: ProvingStage.Mining, label: "Mining" },
  ]
  const allDone =
    args.highLevel === "successful" || args.highLevel === "replaced"
  return STAGES.map(({ stage, label }) => {
    if (allDone) return { label, status: "done" as const }
    if (args.snapshot.completed[stage]) return { label, status: "done" as const }
    if (args.snapshot.stage === stage) return { label, status: "active" as const }
    return { label, status: "upcoming" as const }
  })
}

/**
 * C3 (cancel-tx review): inner overlay component that drives the
 * `NativeTxDetailView` with remediation state for a token transfer row.
 *
 * Why a dedicated component: `useActivityRowRemediation` is a real React
 * hook that subscribes to the lifecycle service + pending store + proving
 * progress emitter. Calling it inline from `ActivityTab` would force the
 * hook to also fire for non-transfer rows (deposits/withdrawals) and would
 * break the rules-of-hooks invariant if the selection cleared. Mounting it
 * inside this component is the bounded, leak-free path.
 *
 * The lifecycle service is acquired here via `getInstance()` (lazy-creating
 * + non-throwing). The singleton reference is stable across the
 * `TxLifecycleBoot` attach, so even if this component mounts before
 * boot has wired persistent stores onto the service, the same reference
 * later receives the attach mutation and listeners fire correctly.
 */
function TxDetailWithRemediation(props: {
  baseDetail: NativeTxDetailDTO
  originalTxHash: string
  wallet: ObsidionWallet
  onClose: () => void
  /**
   * U4: live `detailedStatus` for the row, sourced from `mergedTransactions`.
   * Re-rendered on every queue/storage tick so the cancel router sees the
   * up-to-date pre/post-submit state. Distinct from `baseDetail` (the
   * snapshot taken at sheet-open) — the snapshot can become stale across
   * stage transitions.
   */
  liveDetailedStatus: string | undefined
}) {
  const { baseDetail, originalTxHash, wallet, onClose, liveDetailedStatus } = props
  const txLifecycleService = TxLifecycleService.getInstance()
  const remediation = useActivityRowRemediation(originalTxHash, {
    wallet,
    txLifecycleService,
    row: {
      canShowCancel: baseDetail.canShowCancel === true,
      canShowSpeedUp: baseDetail.canShowSpeedUp === true,
      // `submittedAt` is informational only on the hook side — the U10
      // visibility flags above are the load-bearing inputs.
      submittedAt: 0,
      // U4: thread the synth-row identifying fields so the hook can detect
      // pre-submit eligibility and route the cancel router off-chain. The
      // `detailedStatus` here comes from `liveDetailedStatus` so cancel-router
      // reads see the up-to-date stage, not the stale sheet-open snapshot.
      synthRow:
        baseDetail.queueId !== undefined
          ? {
              queueId: baseDetail.queueId,
              operationId: baseDetail.operationId,
              detailedStatus: liveDetailedStatus,
            }
          : undefined,
    },
  })

  // U2: live four-row stage feed (sim → witgen → prove → mine). Reads the
  // proving-progress snapshot on mount + subscribes to events for this op id.
  const stageSnapshot = useTxStageFeed(baseDetail.operationId)

  // Mirror the hook output onto the wire DTO. The native side renders
  // `remediation.inFlight` / `remediation.terminal` directly off this.
  // FIX-MED1 (cancel-tx review round-2): carry `leg` and `reason`
  // through to the native terminal DTO. SwiftUI uses `leg` to pick the
  // replacement-vs-original copy and `reason` for submit-error
  // detail. Defaults: leg falls back to baseDetail.leg (the row's own
  // kind from `transformTransactions`); reason is undefined for non
  // submit-error terminals.
  // U3: layer race-terminal state onto the high-level pill so a Speed-Up that
  // succeeds reads "Replaced" and a post-submit on-chain cancel reads
  // "Cancelled". The `detailedStatus`-derived pill from `buildTxDetailDTO`
  // covers the steady-state cases; this overrides only when the remediation
  // hook sees a race terminal.
  const layeredHighLevelStatus = useMemo<NativeTxDetailDTO["highLevelStatus"]>(() => {
    const t = remediation.terminalState
    if (t === "mined-as-replacement") return "replaced"
    if (t === "cancelled-local") return "cancelled"
    return baseDetail.highLevelStatus
  }, [baseDetail.highLevelStatus, remediation.terminalState])

  const detailWithRemediation = useMemo<NativeTxDetailDTO>(
    () => ({
      ...baseDetail,
      // U2: replace the empty `steps: []` placeholder with the live four-row
      // stage feed.
      steps: buildStageSteps({
        snapshot: stageSnapshot,
        highLevel: layeredHighLevelStatus,
      }),
      highLevelStatus: layeredHighLevelStatus,
      remediation: {
        inFlight:
          remediation.inFlight === null
            ? null
            : (remediation.inFlight as "cancel" | "speedup"),
        terminal: remediation.terminalState
          ? {
              state: mapTerminalForNative(remediation.terminalState),
              // FIX-MED2 (cancel-tx review round-2): use the persisted race
              // kind so terminal copy renders the replacement leg even after
              // `inFlight` goes null. `inFlight` is the in-flight indicator
              // and is correctly null once the race is terminal — using it
              // would make every terminal row look like a regular send.
              leg: remediation.terminalLeg ?? baseDetail.leg,
              reason: remediation.errorReason,
            }
          : null,
        transitionalCopy: remediation.transitionalSignal ?? null,
        originalStillPending: remediation.isStillPending,
      },
    }),
    [baseDetail, remediation, stageSnapshot, layeredHighLevelStatus],
  )

  const detailJson = useMemo(
    () => JSON.stringify(detailWithRemediation),
    [detailWithRemediation],
  )

  const onRequestRowCancel = useCallback(() => {
    void remediation.requestCancel()
  }, [remediation])

  const onRequestRowSpeedUp = useCallback(
    (event: { nativeEvent: { multiplier: number } }) => {
      const m = event.nativeEvent.multiplier
      if (m === 1.5 || m === 2 || m === 3) {
        void remediation.requestSpeedUp(m)
      }
    },
    [remediation],
  )

  return (
    <NativeTxDetailView
      style={StyleSheet.absoluteFill}
      pointerEvents="auto"
      detail={detailJson}
      onClose={onClose}
      onRequestRowCancel={onRequestRowCancel}
      onRequestRowSpeedUp={onRequestRowSpeedUp}
    />
  )
}

/**
 * Map the SDK's kebab-case terminal state names onto the native side's
 * camelCase enum values (mirrors `NativeRowTerminalDTO['state']`).
 */
function mapTerminalForNative(
  terminal: import("@obsidion/proving-progress").TxRaceTerminalState,
): "cancelledLocal" | "minedAsReplacement" | "minedAsOriginal" | "alreadyMinedSkip" | "bothFailed" | "submitError" {
  switch (terminal) {
    case "cancelled-local":
      return "cancelledLocal"
    case "mined-as-replacement":
      return "minedAsReplacement"
    case "mined-as-original":
      return "minedAsOriginal"
    case "already-mined-skip":
      return "alreadyMinedSkip"
    case "both-failed":
      return "bothFailed"
    case "submit-error":
      return "submitError"
  }
}

export default function ActivityTab() {
  const { obsidionAccount } = useAccountContext()
  const { transactions } = useTransactions(obsidionAccount)
  const { obsidionWallet } = useAztecContext()
  const navigation = useNavigation()
  const walletConnect = useWalletConnect()
  const {
    setTabBarHidden,
    onDepositFlowStartWithWallet,
    onWithdrawFlowStartForLinkedWallet,
  } = useBottomSheet()

  const [deposits, setDeposits] = useState<DepositRecord[]>(() => depositStore.list())
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>(() =>
    withdrawalStore.list(),
  )
  const [feedItems, setFeedItems] = useState<BridgeItem[]>(() => bridgeFeed.list())
  const [activeFilter, setActiveFilter] = useState<ActivityFilter | null>(null)
  const [selectedTx, setSelectedTx] = useState<NativeTxDetailDTO | null>(null)

  // U10: subscribe to the wallet's persistent pending-tx store so threshold
  // flags (`canShowCancel` / `canShowSpeedUp`) hide the moment a record is
  // TTL-evicted or terminal-removed. The store is constructed in
  // `app/_layout.tsx` — if it isn't ready yet, fall back to an empty list.
  const pendingTxStore = useMemo(() => getPendingTxStoreSingletonOrUndefined(), [])
  const pendingRecords = usePendingTxList(pendingTxStore)
  const pendingTxHashes = useMemo<ReadonlySet<string>>(
    () => new Set(pendingRecords.map((r) => r.txHash.toLowerCase())),
    [pendingRecords],
  )
  // H1: per-hash record map so threshold math uses node-submit time.
  const pendingRecordsByHash = useMemo<ReadonlyMap<string, PendingTxRecord>>(
    () => {
      const m = new Map<string, PendingTxRecord>()
      for (const r of pendingRecords) m.set(r.txHash.toLowerCase(), r)
      return m
    },
    [pendingRecords],
  )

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
    setFeedItems(bridgeFeed.list())
    const unsubscribe = bridgeFeed.onChanged((items) => setFeedItems(items))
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

  const mergedTransactions = useMemo(
    () => [
      // U10: `Date.now()` is evaluated on every memo recompute. The driving
      // tick comes from `useTransactions`' 3s refresh and the
      // `pendingTxStore.onUpdated` subscription via `usePendingTxList` —
      // both fire while a row is in-flight, so SPEEDUP_VISIBLE_THRESHOLD_MS
      // (default 20s) is crossed within one refresh window of becoming
      // eligible. No dedicated stuck-tx interval is needed.
      ...transformTransactions(transactions, {
        pendingTxHashes,
        pendingRecordsByHash,
        now: Date.now(),
      }),
      ...transformDeposits(visibleDeposits),
      ...transformWithdrawals(withdrawals),
    ],
    [transactions, visibleDeposits, withdrawals, pendingTxHashes, pendingRecordsByHash],
  )

  const nativeTransactions = useMemo(
    () => JSON.stringify(mergedTransactions),
    [mergedTransactions],
  )

  const selectedTxJson = useMemo(
    () => (selectedTx ? JSON.stringify(selectedTx) : ""),
    [selectedTx],
  )

  // ── WalletHistory overlay (unchanged from pre-V2 routing) ─────────────

  const [viewingWalletAddress, setViewingWalletAddress] = useState<string | null>(null)

  const walletHistoryProps = useMemo(() => {
    if (!viewingWalletAddress) return null
    const props = buildWalletHistoryProps({
      targetAddressLower: viewingWalletAddress.toLowerCase(),
      feedItems,
      walletContext: {
        walletAddress: walletConnect.connectedAddress ?? undefined,
        walletImageUrl:
          walletConnect.connectedWalletIcon ??
          WALLETS.find((w) => w.id === walletConnect.connectedWalletId)?.image_url,
      },
    })
    if (!props) return null
    return {
      walletName: props.walletName,
      walletAddress: props.walletAddressDisplay,
      walletAddressFull: props.walletAddressFull,
      walletImageUrl: props.walletImageUrl,
      transactions: props.transactions,
    }
  }, [
    viewingWalletAddress,
    feedItems,
    walletConnect.connectedAddress,
    walletConnect.connectedWalletIcon,
    walletConnect.connectedWalletId,
  ])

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

      // Deposit + withdrawal rows continue to route to the WalletHistory
      // chat-thread view so the grouped-by-wallet flow stays reachable.
      const deposit = deposits.find(
        (d) => d.depositAddress.toLowerCase() === id.toLowerCase(),
      )
      if (deposit?.walletAddress) {
        setViewingWalletAddress(deposit.walletAddress)
        setTabBarHidden(true)
        return
      }
      const withdrawal = withdrawals.find((w) => (w.l2TxHash ?? w.localId) === id)
      if (withdrawal?.recipient) {
        setViewingWalletAddress(withdrawal.recipient)
        setTabBarHidden(true)
        return
      }

      // Token/faucet transfer rows open the new TxDetail overlay.
      const tx = mergedTransactions.find((t) => t.id === id)
      if (tx) {
        setSelectedTx(buildTxDetailDTO(tx))
      }
    },
    [deposits, withdrawals, mergedTransactions, setTabBarHidden],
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

  useFocusEffect(
    useCallback(() => {
      return () => {
        setSelectedTx(null)
      }
    }, []),
  )

  const handleWalletHistoryBack = useCallback(() => {
    setViewingWalletAddress(null)
    setTabBarHidden(false)
  }, [setTabBarHidden])

  const handleWithdrawFromHistory = useCallback(() => {
    if (!walletHistoryProps?.walletAddressFull) return
    const address = walletHistoryProps.walletAddressFull
    const alias = walletHistoryProps.walletName
    setViewingWalletAddress(null)
    setTabBarHidden(false)
    navigation.navigate("index" as never)
    requestAnimationFrame(() => onWithdrawFlowStartForLinkedWallet({ address, alias }))
  }, [
    walletHistoryProps,
    navigation,
    setTabBarHidden,
    onWithdrawFlowStartForLinkedWallet,
  ])

  const handleDepositFromHistory = useCallback(async () => {
    const walletName = walletHistoryProps?.walletName ?? ""
    const isCoinbase = walletName.toLowerCase().includes("coinbase")
    const isManual = walletName === "External Wallet"

    if (isCoinbase || isManual) {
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
        setShowManualTransfer(true)
      } catch (err) {
        console.error("[Activity] Failed to generate deposit address:", err)
        Alert.alert("Error", "Failed to get deposit address.")
      } finally {
        setManualIsGenerating(false)
      }
      return
    }

    const walletNameLower = walletName.toLowerCase()
    const wallet = WALLETS.find(
      (w: any) =>
        walletNameLower.includes(w.name?.toLowerCase()) ||
        w.name?.toLowerCase().includes(walletNameLower),
    )
    setViewingWalletAddress(null)
    setTabBarHidden(false)
    navigation.navigate("index" as never)
    if (wallet) {
      requestAnimationFrame(() => onDepositFlowStartWithWallet(wallet as any))
    }
  }, [
    walletHistoryProps,
    walletConnect,
    userTag,
    navigation,
    setTabBarHidden,
    onDepositFlowStartWithWallet,
  ])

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

  const showWalletHistory = viewingWalletAddress !== null && walletHistoryProps !== null
  const showTxDetail = selectedTx !== null

  // FIX-CRIT2 (cancel-tx review round-2): drop the empty-deps useMemo
  // capture of `TxLifecycleService.getInstance()`. The singleton's
  // accessor is lazy-creating + non-throwing, and `attach(opts)` later
  // mutates the same reference — there's no React-state we need to
  // mirror here. The lifecycle service is acquired inline in render so
  // a re-render after `TxLifecycleBoot` attaches sees the freshly
  // wired instance.
  //
  // Remediation should attach when the selected row is a non-terminal
  // token transfer — either with a live pending record (post-submit) OR
  // with an active synth-row queueId (pre-submit). For pre-submit synth
  // rows, `txHash === ""` so `pendingTxHashes` cannot match; we gate on
  // `queueId` instead. The set excludes terminal rows so finished sheets
  // close via the existing path.
  const activeQueueIds = useMemo<ReadonlySet<string>>(() => {
    const s = new Set<string>()
    for (const tx of mergedTransactions) {
      if (!tx.queueId) continue
      const ds = tx.detailedStatus
      if (
        ds === QueueStatus.SUCCESS ||
        ds === QueueStatus.FAILED ||
        ds === QueueStatus.CANCELLED ||
        ds === QueueStatus.REPLACED
      ) {
        continue
      }
      s.add(tx.queueId)
    }
    return s
  }, [mergedTransactions])

  const isTransferKind =
    selectedTx !== null &&
    (selectedTx.kind === "transferSent" || selectedTx.kind === "transferReceived")
  const hasLivePendingRecord =
    isTransferKind && pendingTxHashes.has((selectedTx?.id ?? "").toLowerCase())
  const hasActiveSynthRow =
    isTransferKind &&
    typeof selectedTx?.queueId === "string" &&
    activeQueueIds.has(selectedTx.queueId)
  const remediationOriginalTxHash =
    selectedTx !== null &&
    isTransferKind &&
    selectedTx.state.kind === "pending" &&
    (hasLivePendingRecord || hasActiveSynthRow)
      ? selectedTx.id
      : null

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

      <NativeWalletHistoryView
        style={StyleSheet.absoluteFill}
        pointerEvents={showWalletHistory ? "auto" : "none"}
        visible={showWalletHistory}
        walletName={walletHistoryProps?.walletName ?? ""}
        walletAddress={walletHistoryProps?.walletAddress ?? ""}
        walletImageUrl={walletHistoryProps?.walletImageUrl}
        transactions={walletHistoryProps?.transactions ?? []}
        onDepositAgainTap={handleDepositFromHistory}
        onWithdrawTap={handleWithdrawFromHistory}
        onBack={handleWalletHistoryBack}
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

      {/* C3: when we have an active token transfer + wallet, mount the
          remediation-aware sheet so Cancel / Speed Up land on the hook.
          Otherwise (deposits/withdrawals/closed) fall back to the plain
          non-remediation sheet. The lifecycle service singleton is
          acquired by the inner component so a post-boot attach is
          observed without a re-mount dance here. */}
      {showTxDetail && remediationOriginalTxHash && obsidionWallet ? (
        <TxDetailWithRemediation
          baseDetail={selectedTx as NativeTxDetailDTO}
          originalTxHash={remediationOriginalTxHash}
          wallet={obsidionWallet as ObsidionWallet}
          onClose={handleTxDetailClose}
          // U4: read the live detailedStatus from the most recent merge so
          // the pre-submit cancel router sees the up-to-date stage.
          liveDetailedStatus={
            (selectedTx as NativeTxDetailDTO).queueId !== undefined
              ? mergedTransactions.find(
                  (t) => t.queueId === (selectedTx as NativeTxDetailDTO).queueId,
                )?.detailedStatus
              : undefined
          }
        />
      ) : (
        <NativeTxDetailView
          style={StyleSheet.absoluteFill}
          pointerEvents={showTxDetail ? "auto" : "none"}
          detail={selectedTxJson}
          onClose={handleTxDetailClose}
        />
      )}
    </View>
  )
}
