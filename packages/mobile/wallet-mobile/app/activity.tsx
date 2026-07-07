import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, StyleSheet, Alert, Share, Linking } from "react-native"
import { useFocusEffect, useRouter } from "expo-router"
import { setSecureClipboardString } from "../modules/secure-clipboard"
import type { Address } from "viem"
import {
  useAccountContext,
  useTransactions,
  usePendingTxList,
  Transaction,
  TokenTransaction,
  FaucetTransaction,
  PaylinkTransaction,
  CANCEL_VISIBLE_THRESHOLD_MS,
  TxLifecycleService,
  TxRaceStorage,
} from "@obsidion/front-core"
import { PaylinkActionEnum } from "@obsidion/core/constants"
import type { PendingTxRecord, ObsidionWallet } from "@obsidion/sdk"
// QueueStatus is the SDK enum (re-exported from `@obsidion/core/constants`).
// Importing from core/constants directly here so the activity.tsx test path
// doesn't drag the full SDK source through `@obsidion/contracts`'s
// codegen-artifact imports — see ci-mobile.yml: CI only builds
// `@obsidion/core`, and `@obsidion/contracts/dist` requires Noir codegen
// that CI doesn't run.
import { QueueStatus } from "@obsidion/core/constants"
import { useAztecContext, validateAddress, isZeroAddress, normalizeTag } from "@obsidion/front-core"
import { useActivityRowRemediation } from "../src/hooks/useActivityRowRemediation"
import {
  NativeActivityView,
  NativeManualTransferView,
  NativeTxDetailView,
  NativeRequestResultSheetView,
  type ActivityFilter,
  type HomeTransactionKind,
  type NativeHomeTransactionAvatar,
  type NativeHomeTransactionDTO,
  type NativeTxDetailDTO,
} from "../modules/native-ui"
import { truncateMiddle } from "@/utils/helpers"
import { avatarColorsForTag } from "../src/utils/avatarColors"
import { buildPaylinkHistoryDetail } from "@/utils/paylinkHistoryDetail"
import { recheckPaylinkClaim } from "@/backend/paylink/PaylinkClaimReconcilerMount"
import { asyncStorageAdapter } from "../src/platform"
import {
  bridgePhaseSubline,
  buildBridgeTxDetailDTO,
  enrichTxDetailWithContact,
  isRealWalletLabel,
  resolveContactByCounterparty,
} from "../src/platform/bridge"
import {
  ActivityFeed,
  DepositStorage,
  DepositTrackingService,
  type DepositRecord,
  type ActivityItem,
  registerAwaitingFundsDeposit,
  WithdrawalStorage,
  type WithdrawalRecord,
  PendingTxStore,
} from "@obsidion/front-core"
import { useWalletConnect } from "../src/contexts/WalletConnectContext"
import { useBottomSheet } from "../src/contexts/BottomSheetContext"
import { getL1TokenAddress, TARGET_CHAIN } from "../src/wallet/config"
import { buildErc20TransferUriWithoutAmount } from "../src/wallet/eip681"
import { USE_SPONSOR_FPC } from "../src/config"
import { useContactsDirectory } from "../src/hooks/useContactsDirectory"
import { useUserProfile } from "../src/profile/useUserProfile"
import { useRefundFlow } from "../src/refund/useRefundFlow"
import { RefundProgressOverlay } from "../src/refund/RefundProgressOverlay"
import { useRequestResult } from "../src/requests/RequestResultProvider"
import { usePaymentRequests } from "../src/hooks/usePaymentRequests"
import { useRequestRowActions } from "../src/hooks/useRequestRowActions"
import { useMinuteTick } from "../src/hooks/useMinuteTick"
import { transformPaymentRequests } from "../src/utils/requestRows"

/**
 * Resolve a counterparty field to a display string for the activity feed.
 *
 * `value` is either an L2 address (sends always carry the address; receives
 * sometimes do, for non-XMTP paths) or a tag (XMTP receives carry the
 * resolved tag directly in `tx.from`). We discriminate by validating against
 * the Aztec L2 address format via `validateAddress` (which delegates to
 * `AztecAddress.fromString`). A `0x` prefix check would be wrong: tags are
 * user-chosen and may legitimately start with `0x`.
 *
 * The optional `resolveTag` callback consults `ContactStorage`; if a tag is
 * found, it replaces the truncated address. Tag-shaped inputs pass through
 * unchanged regardless of the resolver.
 */
export type CounterpartyResolver = (address: string) => string | undefined

function resolveCounterparty(value: string | undefined, resolveTag?: CounterpartyResolver): string {
  if (!value) return "Unknown"
  if (!validateAddress(value)) return value
  return resolveTag?.(value) ?? truncateMiddle(value, 15)
}

/**
 * Counterparty label for *received* rows. Receives from a known tag
 * resolve to "@tag"; an explicit non-address label (e.g. an alias
 * already resolved upstream) passes through unchanged.
 * Default to "Private Money" for unknown or unlabelled addresses.
 *
 * A receive whose sender is the zero address is a MINT (faucet drip from the
 * token contract). The zero-address guard runs first so the row reads
 * "Faucet" rather than the bare zero hex.
 */
function resolveReceiveCounterparty(
  value: string | undefined,
  resolveTag?: CounterpartyResolver,
): string {
  if (isZeroAddress(value)) return "Faucet"
  if (!value) return "Private Money"
  if (!validateAddress(value)) return value
  return resolveTag?.(value) ?? "Private Money"
}

/**
 * Optional resolver for the row's contact-style avatar. Returns the
 * contact's display name + a two-colour gradient seed when the
 * counterparty address resolves to a saved contact; the bridge layer
 * decodes this into `HomeTransactionAvatar.contact`, which renders via
 * `GradientInitialAvatar` — the same component the tx-details and
 * contact-profile heroes use, so a row and its sheet share one visual
 * identity. Returns `undefined` for unsaved counterparties (the row
 * falls back to the brand-gradient circle).
 */
export type ContactAvatarResolver = (
  address: string,
) => { name: string; colorHex: [string, string] } | undefined

/**
 * Resolves an L1 wallet address to its saved user label, or `undefined` when
 * the wallet is unknown / unlabelled. Bridge deposit rows carry only the auto
 * wallet name / "External Wallet" on the record, so the row title resolves the
 * saved contact label (set by the matching saved-recipient / deposit-attested
 * contact) by funding address — mirroring how withdrawals read `recipientAlias`.
 */
export type WalletLabelResolver = (address: string | undefined) => string | undefined

/**
 * Which Transaction rows are admitted into the Activity feed (and the Home
 * tab's recent-transactions card, which uses the same projection). Admits
 * sends, faucets, paylink-create (PAY), paylink-claim (CLAIM, all flavors),
 * and paylink-refund (CLAIM_BACK) rows. Account-creation rows are filtered
 * because the activity tab doesn't show them; terminal status sub-states
 * (CLAIMED, REFUNDED) live on rows that already carry CLAIM / CLAIM_BACK,
 * so they don't need their own admission entry.
 *
 * Cancellability is enforced downstream in `transformTransactions` (claim
 * and refund rows have `canShowCancel === false` regardless of pending-
 * record / threshold state), not in this predicate.
 */
function isVisibleActivityRow(
  tx: Transaction,
): tx is TokenTransaction | FaucetTransaction | PaylinkTransaction {
  if (!("token" in tx) || tx.token == null) return false
  if (tx.action === "send" || tx.action === "receive" || tx.action === "faucet") return true
  if (tx.action === PaylinkActionEnum.PAY) return true
  if (tx.action === PaylinkActionEnum.CLAIM) return true
  if (tx.action === PaylinkActionEnum.CLAIM_BACK) return true
  return false
}

function formatFiat(amount: number, price: number, sign: "+" | "-"): string {
  const fiat = Math.abs(amount * price)
  return `${sign}$${fiat.toFixed(2)}`
}

/**
 * Narrow `Transaction["kind"]` (`OriginalFlowKind | undefined` — `"send"`,
 * `"withdraw"`, `"paylink-create"`, `"paylink-claim"`, `"paylink-refund"`)
 * to the bridge DTO's `legKind` (`"send" | "cancel"`). `legKind` encodes
 * original-vs-replacement-leg, NOT flow kind — race-leg rows aren't
 * persisted as Transaction records, so the mapper sees only original-flow
 * kinds. All of them map to `"send"` legKind; flow-specific copy (Cancel
 * button text, terminal pill copy) keys on a separate `flowKind` DTO
 * field, not `legKind`. Anything outside the expected set (defensive,
 * e.g. legacy data) gets dev-warned and falls back to "send".
 */
function toNativeLegKind(kind: Transaction["kind"]): "send" | "cancel" {
  if (
    kind === undefined ||
    kind === "send" ||
    kind === "withdraw" ||
    kind === "paylink-create" ||
    kind === "paylink-claim" ||
    kind === "paylink-refund"
  ) {
    return "send"
  }
  if (__DEV__) {
    console.warn("[activity] unknown tx.kind, defaulting to 'send'", kind)
  }
  return "send"
}

/**
 * Compute the per-row Cancel visibility flag from `submittedAt`.
 *
 * - Pre-submit synth row (`queueId` set, `txHash === ""`): wallet's
 *   `requestLocalCancel` aborts the in-flight prove off-chain and
 *   `cancelPreSubmitByQueueId` writes the synth-row terminal — no
 *   PendingTxRecord required. Cancel is visible immediately.
 *
 * - Post-submit row (`txHash` populated): the original gate applies.
 *   `canShowCancel = !terminal && pendingTxStoreHasRecord && (now - submittedAt) >= CANCEL_VISIBLE_THRESHOLD_MS`
 *
 *   The `pendingTxStoreHasRecord` check naturally handles the TTL-eviction
 *   carve-out — once the encrypted pending record is gone, the row's
 *   construction inputs are unrecoverable so Cancel must hide regardless
 *   of what `TransactionStorage` still shows.
 */
function computeRowVisibilityFlags(args: {
  pending: boolean
  submittedAtMs: number
  hasPendingRecord: boolean
  now: number
}): { canShowCancel: boolean } {
  if (!args.pending) {
    return { canShowCancel: false }
  }
  // pre-submit Cancel is no longer surfaced through
  // the activity sheet — the in-flow modal owns the pre-submit Cancel
  // affordance now. The detail sheet's Cancel button is post-submit-only
  // (on-chain replacement-tx race), gated on the pending record being
  // present and the visibility threshold elapsed.
  const canShowCancel =
    args.hasPendingRecord && args.now - args.submittedAtMs >= CANCEL_VISIBLE_THRESHOLD_MS
  return { canShowCancel }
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
  return "depositAddress" in record ? record.depositAddress : (record.l2TxHash ?? record.localId)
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
  return `${"depositAddress" in record ? "deposit" : "withdrawal"}:${bridgeRecordId(record)}:${record.phase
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
  opts: {
    pendingTxHashes: ReadonlySet<string>
    /** H1 (cancel-tx review): per-hash pending record map so threshold math
     *  uses `pendingRecord.submittedAt` (node-submit time) instead of
     *  `tx.startTime` (user-tap time). Falls back to `tx.startTime` only
     *  when no pending record exists. */
    pendingRecordsByHash?: ReadonlyMap<string, PendingTxRecord>
    now: number
    /** Optional row-avatar resolver — see `ContactAvatarResolver`. When
     *  supplied, transfer rows whose counterparty resolves to a saved
     *  contact emit `avatar: { type: "contact", … }` so the row uses the
     *  same `GradientInitialAvatar` the tx-details hero renders. */
    resolveContactAvatar?: ContactAvatarResolver
  } = {
      pendingTxHashes: new Set(),
      pendingRecordsByHash: new Map(),
      now: Date.now(),
    },
): NativeHomeTransactionDTO[] {
  return transactions.filter(isVisibleActivityRow).map((tx) => {
    const isSend = tx.action === "send"
    const isFaucet = tx.action === "faucet"
    const isPaylinkCreate = tx.action === PaylinkActionEnum.PAY
    const isPaylinkClaim = tx.action === PaylinkActionEnum.CLAIM
    const isPaylinkRefund = tx.action === PaylinkActionEnum.CLAIM_BACK
    const toAddress: string | undefined =
      isSend && "to" in tx && typeof tx.to === "string" ? tx.to : undefined
    const fromAddress: string | undefined =
      !isSend && !isPaylinkCreate && "from" in tx && typeof tx.from === "string"
        ? tx.from
        : undefined

    // paylink-create rows project to `outgoingLink` (kindMap routes to
    // `transferSent` SwiftUI-side); paylink-claim / paylink-refund project to
    // `received`. All three render a "… via link" title + the chain-link
    // glyph avatar. The flavor (direct / email / zk) and any email recipient
    // are no longer surfaced on the row
    const kind: HomeTransactionKind = isPaylinkCreate
      ? "outgoingLink"
      : isSend
        ? "sent"
        : "received"
    const counterparty = isPaylinkCreate
      ? "Sent via link"
      : isPaylinkClaim
        ? "Received via link"
        : isPaylinkRefund
          ? "Refunded via link"
          : isFaucet
            ? "Faucet drip"
            : isSend
              ? resolveCounterparty(toAddress, resolveTag)
              : resolveReceiveCounterparty(fromAddress, resolveTag)

    // Every row now renders a signed fiat figure (`+$47.63` / `-$25.00`).
    // The receive pipeline doesn't always populate `tx.token.price`,
    // so fall back to a 1:1 rate. The wallet's assets are
    // USD-pegged (USDC).
    const amountFormatted =
      isSend || isPaylinkCreate
        ? formatFiat(tx.token?.amount ?? 0, tx.token?.price ?? 0, "-")
        : formatFiat(tx.token?.amount ?? 0, tx.token?.price || 1, "+")

    const pending = tx.status === "pending"
    const txHashKey = (tx.txHash ?? "").toLowerCase()
    const pendingRecord = opts.pendingRecordsByHash?.get(txHashKey)
    // H1: prefer the pending record's `submittedAt` (set immediately after
    // node.sendTx returns) over the row's `startTime` (set when the user
    // first taps Confirm). On long-prove paths the gap between the two
    // can exceed 30s; threshold-driven affordances should reference the
    // submit time, not the user-tap time.
    const submittedAtMs = pendingRecord?.submittedAt ?? tx.startTime ?? tx.timestamp
    const hasPendingRecord = txHashKey.length > 0 && opts.pendingTxHashes.has(txHashKey)
    // Send synth row: any pending send row that still carries a `queueId`
    // (cleared only at terminal by `updateTransactionCompletion` /
    // `updateByTxHash`). This is the COARSE VISIBILITY flag — Cancel
    // stays visible across the entire pending lifetime regardless of
    // whether the txHash has been patched yet or whether the React
    // `pendingTxHashes` Set has caught up via the PendingTxStore
    // subscription. `useActivityRowRemediation`'s `preSubmitEligible` /
    // `postSubmitEligible` perform the precise routing based on
    // `detailedStatus` + opContext + pendingRecord. Faucet rows are
    // excluded — they have no Cancel surface.
    //
    // Why not also gate on empty txHash: between
    // `provingProgress.emitStageStart(Mining)` and the React-side
    // `pendingTxHashes` Set updating from `pendingTxStore.onUpdated`,
    // the row briefly has `detailedStatus = MINING` + a real `txHash`
    // but `pendingTxHashes` is still stale. If we required empty
    // txHash, Cancel would flicker false during this window. The
    // queueId-only check is monotonic — true from row creation to
    // terminal write — so visibility is continuous.
    // removed the `isPreSubmitSynth` admission.
    // Pre-submit Cancel is owned by the in-flow modal now; the detail-sheet
    // Cancel button is strictly the post-submit on-chain race path.
    const flags = computeRowVisibilityFlags({
      pending,
      submittedAtMs,
      hasPendingRecord,
      now: opts.now,
    })

    // paylink rows have `token?: TokenInTxService` (optional in the
    // type), but the cancellable filter ensures `token != null` so this is
    // a safe non-null read. Default to 0/0 if token is somehow missing —
    // the row still renders, just without a fiat figure.
    const tokenAmount = tx.token?.amount ?? 0
    const tokenPrice = tx.token?.price ?? 0
    // Emit `flowKind` on the activity row DTO
    // so SwiftUI surfaces (CancelConfirmSheet, TxRaceTerminalPill,
    // eligibilityMicrocopy) can render kind-aware copy. Distinct from
    // `legKind` (original-vs-replacement-leg) — `flowKind` is the original
    // tx's flow kind, sourced from `tx.kind`. Defaults to `"send"` when the
    // row was written before the `kind` field existed (legacy data).
    // paylink-claim / paylink-refund rows omit `flowKind` (undefined) —
    // the Swift `ActivityTxFlowKind` enum has no case for them, and every
    // user-visible flowKind consumer is unreachable for these rows (Cancel
    // surface gated by canShowCancel=false; terminal pill gated indirectly
    // by TxRaceRecord presence, which a row with hidden Cancel can never
    // create). See plan 2026-05-12-002 Key Technical Decisions.
    const flowKind: "send" | "withdraw" | "paylink-create" | undefined =
      isPaylinkClaim || isPaylinkRefund
        ? undefined
        : tx.kind === "withdraw" || tx.kind === "paylink-create"
          ? tx.kind
          : "send"
    // paylink-create rows carry the share-sheet payload so taps from
    // history can re-open the same SwiftUI sheet that appeared at
    // creation. Pure pass-through from `tx.paylink` (the claim URL
    // persisted by `TransactionStorage`); other transaction kinds leave
    // this undefined.
    const paylinkDetail = isPaylinkCreate
      ? buildPaylinkHistoryDetail(
        tx as PaylinkTransaction,
        amountFormatted,
        counterparty,
        undefined,
        Math.floor(opts.now / 1000),
      )
      : null
    const highLevelStatus = deriveHighLevelStatus({
      detailedStatus: tx.detailedStatus,
      legacyStatus: tx.status,
    })
    // The row's status badge is derived from `phaseLabel`. Terminal
    // non-success states (failed / cancelled / replaced) take precedence so
    // they don't look identical to successful rows. A created-but-unclaimed
    // paylink (the escrow create tx succeeded but no one has claimed or
    // refunded yet) carries "Pending" so it reads as awaiting claim on the
    // list. Its Cancel/Share actions live on the detail sheet.
    // Otherwise `phaseLabel` is undefined.
    const terminalNonSuccessLabel =
      highLevelStatus === "failed"
        ? "Failed"
        : highLevelStatus === "cancelled"
          ? "Cancelled"
          : highLevelStatus === "replaced"
            ? "Replaced"
            : undefined
    // Row avatar — for transfer rows whose counterparty address resolves
    // to a saved contact, emit a `GradientInitialAvatar`-shaped payload
    // matching the tx-details hero. Faucets, paylinks, and unresolved
    // sends/receives fall through to undefined → brandGradient default
    // on the Swift side.
    const counterpartyAddress = isSend ? toAddress : fromAddress
    const isPaylinkRow = isPaylinkCreate || isPaylinkClaim || isPaylinkRefund
    const avatar: NativeHomeTransactionAvatar | undefined = isPaylinkRow
      ? // Paylink rows ("Sent via link" / "Requested via link") use the
      // brand-gradient chain-link glyph.
      { type: "linkGlyph" }
      : isFaucet
        ? undefined // Faucet drip → default brand-gradient circle.
        : (() => {
          const c = counterpartyAddress
            ? opts.resolveContactAvatar?.(counterpartyAddress)
            : undefined
          if (c) return { type: "contact" as const, name: c.name, colorHex: c.colorHex }
          // Private receives (no resolvable sender) get a labelled letter
          // avatar matching the "Private Money" counterparty so the row
          // isn't a blank gradient circle. Zero-address mints get the same
          // treatment under the "Faucet" label, with a distinct gradient seed
          // so the two read as different counterparties.
          if (!isSend && (counterparty === "Private Money" || counterparty === "Faucet")) {
            return {
              type: "contact" as const,
              name: counterparty,
              colorHex: avatarColorsForTag(
                counterparty === "Faucet" ? "faucet" : "private-money",
              ),
            }
          }
          return undefined
        })()
    return {
      id: tx.txHash || tx.queueId || String(tx.timestamp),
      counterparty,
      timestampMs: tx.timestamp,
      amountFormatted,
      kind,
      pending,
      // For sent paylinks, surface the claim lifecycle (Awaiting claim / Claimed
      // / Refunded / Expired) on the row's secondary line; other kinds keep the
      // terminal-non-success label. `expirationStatus` is the status label
      // computed by buildPaylinkHistoryDetail.
      phaseLabel: paylinkDetail?.expirationStatus ?? terminalNonSuccessLabel,
      avatar,
      legKind: toNativeLegKind(tx.kind),
      flowKind,
      paylink: paylinkDetail ?? undefined,
      // Row actions (frame 7645-4792). Share is always available on a sent
      // paylink; Cancel (refund) only once the escrow is reclaimable — the
      // contract only lets the creator reclaim an EXPIRED link (see the
      // buildTxDetailDTO note re: cancelReclaim).
      actions: paylinkDetail
        ? [
            ...(paylinkDetail.expirationStatus === "Expired"
              ? [{ id: "refund", title: "Cancel", style: "neutral" as const }]
              : []),
            ...(paylinkDetail.expirationStatus === "Awaiting claim" ||
            paylinkDetail.expirationStatus === "Expired"
              ? [
                  {
                    id: "share-link",
                    title: "Share",
                    style: "gradient" as const,
                    icon: "share" as const,
                  },
                ]
              : []),
          ]
        : undefined,
      // paylink-claim and paylink-refund rows are never cancellable from
      // the Activity surface. `persistPendingRecord` writes a
      // `PendingTxRecord` for every kind (ObsidionWallet.ts:1985-2045), so
      // `hasPendingRecord` becomes true past the visibility threshold and
      // `computeRowVisibilityFlags` would otherwise surface the Cancel
      // affordance for these rows. The override is necessary, not
      // redundant.
      canShowCancel: isPaylinkClaim || isPaylinkRefund ? false : flags.canShowCancel,
      // synth-row identifying fields. `queueId` survives the synth →
      // real-hash patch transition; the mount gate uses it as a stable key
      // for the detail sheet. `txHash` is the real on-chain hash (empty
      // until `patchTxHashForQueue` runs) — distinct from the overloaded
      // `id` so the cancel router can use it directly without parsing.
      queueId: tx.queueId,
      operationId: tx.operationId,
      txHash: tx.txHash || undefined,
      detailedStatus: tx.detailedStatus,
      // pre-derived high-level pill, forwarded onto the detail DTO.
      // Race-terminal state is layered in by the remediation hook.
      highLevelStatus,
    }
  })
}

/**
 * map the row's `detailedStatus` (and the optional race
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

// Row avatar for bridge deposit/withdrawal rows: the brand-gradient circle.
// Bridge rows represent value moving to/from a linked external wallet.
// The wallet name is the row title.
function bridgeAvatarFromWallet(): NativeHomeTransactionAvatar {
  return { type: "walletGlyph" }
}

export function transformInFlightDeposits(
  deposits: DepositRecord[],
  now: number,
  resolveContactAvatar?: ContactAvatarResolver,
  resolveWalletLabel?: WalletLabelResolver,
): NativeHomeTransactionDTO[] {
  return deposits
    .filter((d) => isInFlightBridgeRecord(d, now, IN_FLIGHT_DEPOSIT_PHASES))
    .map((d) => {
      const amountNumber = Number(d.amount)
      const amount = Number.isFinite(amountNumber) ? amountNumber : 0
      return {
        id: d.depositAddress,
        counterparty: isZeroAddress(d.fundingFromAddress ?? d.walletAddress)
          ? "Faucet"
          : (resolveWalletLabel?.(d.fundingFromAddress ?? d.walletAddress) ??
            d.walletName ??
            "Stealth deposit"),
        timestampMs: d.startTime,
        amountFormatted: formatFiat(amount, 1, "+"),
        kind: "deposit" as const,
        pending: true,
        phaseLabel: isTerminalBridgePhase(d.phase)
          ? terminalPhaseLabel(d.phase)
          : bridgePhaseSubline(d.phase),
        avatar: bridgeAvatarFromWallet(),
      }
    })
    .sort((a, b) => b.timestampMs - a.timestampMs)
}

export function transformDeposits(
  deposits: DepositRecord[],
  resolveContactAvatar?: ContactAvatarResolver,
  resolveWalletLabel?: WalletLabelResolver,
): NativeHomeTransactionDTO[] {
  return deposits.map((d) => {
    const isPending = d.phase !== "done" && d.phase !== "failed"
    const amountNumber = Number(d.amount)
    const amount = Number.isFinite(amountNumber) ? amountNumber : 0
    // Terminal deposits aren't covered by `transformInFlightDeposits`,
    // so the failed / done label has to come from here to render on the
    // row's secondary line. Mirrors the withdraw treatment.
    const phaseLabel = isTerminalBridgePhase(d.phase) ? terminalPhaseLabel(d.phase) : undefined
    return {
      id: d.depositAddress,
      counterparty: isZeroAddress(d.fundingFromAddress ?? d.walletAddress)
        ? "Faucet"
        : (resolveWalletLabel?.(d.fundingFromAddress ?? d.walletAddress) ??
          d.walletName ??
          "Stealth deposit"),
      timestampMs: d.startTime,
      amountFormatted: formatFiat(amount, 1, "+"),
      kind: "deposit",
      pending: isPending,
      phaseLabel,
      avatar: bridgeAvatarFromWallet(),
    }
  })
}

/**
 * high-level pill projection for withdraw rows. Distinguishes
 * cancel-driven failures ("cancelled") from generic L1-redeem failures
 * ("failed") via the new `cancelReason` field.
 */
function deriveWithdrawalHighLevelStatus(
  w: WithdrawalRecord,
): "pending" | "successful" | "failed" | "cancelled" {
  if (w.phase === "done") return "successful"
  if (w.phase === "failed") {
    return w.cancelReason !== undefined ? "cancelled" : "failed"
  }
  return "pending"
}

/**
 * terminal phase label for withdraw rows that branches on
 * `cancelReason`. Failed-with-cancel-reason renders as "Cancelled" instead
 * of "Failed" so the activity-row presenter doesn't conflate the two.
 */
function withdrawalTerminalPhaseLabel(w: WithdrawalRecord): string | undefined {
  if (w.phase === "done") return "Complete"
  if (w.phase === "failed") {
    return w.cancelReason !== undefined ? "Cancelled" : "Failed"
  }
  return undefined
}

export function transformInFlightWithdrawals(
  withdrawals: WithdrawalRecord[],
  now: number,
  resolveContactAvatar?: ContactAvatarResolver,
): NativeHomeTransactionDTO[] {
  return withdrawals
    .filter((w) => isInFlightBridgeRecord(w, now, IN_FLIGHT_WITHDRAWAL_PHASES))
    .map((w) => {
      const amountNumber = Number(w.amount)
      const amount = Number.isFinite(amountNumber) ? amountNumber : 0
      const recipientLabel = w.recipientAlias ?? truncateMiddle(w.recipient, 15)
      const terminalLabel = withdrawalTerminalPhaseLabel(w)
      return {
        id: w.l2TxHash ?? w.localId,
        counterparty: recipientLabel,
        timestampMs: w.startTime,
        amountFormatted: formatFiat(amount, 1, "-"),
        kind: "withdraw" as const,
        pending: true,
        phaseLabel: terminalLabel ?? bridgePhaseSubline(w.phase),
        avatar: bridgeAvatarFromWallet(),
        // surface synth-row identifying fields so the activity-row
        // mount gate can resolve the cancel sheet for pre-submit-phase
        // withdraw rows. `canShowCancel` is monotonically true while the
        // L2 burn is being prepared (`phase === "submitting"`); flips
        // false once the row reaches `l2_mined` or any terminal phase.
        legKind: "send" as const,
        // Emit flowKind so withdraw
        // activity rows render the right kind-aware copy when the user
        // opens the detail sheet's CancelConfirmSheet / TxRaceTerminalPill
        // / eligibility microcopy. Without this, withdraw rows fall back
        // to `.send` and show "Cancel payment?" copy.
        flowKind: "withdraw" as const,
        canShowCancel: w.phase === "submitting",
        queueId: w.localId,
        operationId: w.operationId,
        txHash: w.l2TxHash,
        detailedStatus: w.detailedStatus,
        highLevelStatus: deriveWithdrawalHighLevelStatus(w),
      }
    })
    .sort((a, b) => b.timestampMs - a.timestampMs)
}

export function transformWithdrawals(
  withdrawals: WithdrawalRecord[],
  resolveContactAvatar?: ContactAvatarResolver,
): NativeHomeTransactionDTO[] {
  return withdrawals.map((w) => {
    const isPending = w.phase !== "done" && w.phase !== "failed"
    const amountNumber = Number(w.amount)
    const amount = Number.isFinite(amountNumber) ? amountNumber : 0
    const recipientLabel = w.recipientAlias ?? truncateMiddle(w.recipient, 15)
    // Terminal withdraw rows are not covered by `applyBridgeInFlightState`
    // (the in-flight transformer only emits rows for non-terminal phases),
    // so the failed / cancelled / done labels have to land here too — or
    // a failed withdrawal shows only a timestamp on its secondary line.
    const phaseLabel = withdrawalTerminalPhaseLabel(w)
    return {
      id: w.l2TxHash ?? w.localId,
      counterparty: recipientLabel,
      timestampMs: w.startTime,
      amountFormatted: formatFiat(amount, 1, "-"),
      kind: "withdraw",
      pending: isPending,
      phaseLabel,
      avatar: bridgeAvatarFromWallet(),
      // same fields as the in-flight transformer, projected onto
      // every withdraw row in the merged feed. Terminal rows have
      // `canShowCancel === false` (gated on phase === "submitting") so
      // the cancel sheet doesn't surface on already-mined / failed rows.
      legKind: "send" as const,
      // Mirror flowKind onto the
      // post-merge withdraw rows so the detail-sheet wire path renders
      // kind-aware copy uniformly across in-flight + completed rows.
      flowKind: "withdraw" as const,
      canShowCancel: w.phase === "submitting",
      queueId: w.localId,
      operationId: w.operationId,
      txHash: w.l2TxHash,
      detailedStatus: w.detailedStatus,
      highLevelStatus: deriveWithdrawalHighLevelStatus(w),
    }
  })
}

/**
 * Partitions the merged Home feed into the two Home transaction tabs so a row
 * lands in exactly one of them. The **"Pending"** tab owns every unsettled
 * item — pending P2P transfers plus the live in-flight
 * deposits / withdrawals. The **"Transactions"** tab shows only
 * settled rows: it excludes any merged row whose `id` appears in the pending
 * list, so a pending tx is never shown in both tabs. The settled list is capped to
 * `settledLimit` (the Home card shows the most-recent few; "See all" routes to
 * the full Activity screen). Both lists come back newest-first.
 *
 * Note on the terminal-flash window: an in-flight transformer keeps a just-
 * completed bridge record for ~1.5s (`isInFlightBridgeRecord`), so during that
 * flash the row is in `pending` only and is excluded from `settled`; once the
 * flash lapses (driven by `useBridgeTerminalFlashTick`) it drops out of
 * `pending` and reappears in `settled`. The handoff is seamless because the
 * exclusion is keyed on the live pending set.
 */
export function splitHomeTransactions(
  merged: NativeHomeTransactionDTO[],
  inFlightDeposits: NativeHomeTransactionDTO[],
  inFlightWithdrawals: NativeHomeTransactionDTO[],
  settledLimit = 5,
): { pending: NativeHomeTransactionDTO[]; settled: NativeHomeTransactionDTO[] } {
  const pendingTransfers = merged.filter(
    (t) =>
      (t.pending || t.phaseLabel === "Pending") && t.kind !== "deposit" && t.kind !== "withdraw",
  )
  const pending = [...pendingTransfers, ...inFlightDeposits, ...inFlightWithdrawals].sort(
    (a, b) => b.timestampMs - a.timestampMs,
  )
  const pendingIds = new Set(pending.map((t) => t.id))
  const settled = [...merged]
    .filter((t) => !pendingIds.has(t.id))
    .sort((a, b) => b.timestampMs - a.timestampMs)
    .slice(0, settledLimit)
  return { pending, settled }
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
    outgoingRequest: "transferSent",
    received: "transferReceived",
    incomingRequest: "transferReceived",
  }
  // Derive sheet state from `highLevelStatus` (source: detailedStatus) so the
  // hero pill flips the moment the bridge writeback patches detailedStatus to
  // SUCCESS — without waiting for the legacy `tx.status` mirror to catch up.
  // Legacy rows without highLevelStatus fall back to the tri-state `pending`.
  const isTerminal =
    tx.highLevelStatus === "successful" ||
    tx.highLevelStatus === "failed" ||
    tx.highLevelStatus === "cancelled" ||
    tx.highLevelStatus === "replaced"
  const showAsPending = tx.highLevelStatus ? tx.highLevelStatus === "pending" : tx.pending
  // outgoingLink rows with a populated `paylink` carrier project to
  // `kind: "paylink"` so the SwiftUI side renders the share sheet.
  // Legacy rows without the carrier keep the generic transferSent layout.
  const isPaylinkShare = tx.kind === "outgoingLink" && tx.paylink !== undefined
  return {
    id: tx.id,
    kind: isPaylinkShare ? "paylink" : kindMap[tx.kind],
    counterparty: tx.counterparty,
    amountFormatted: tx.amountFormatted,
    createdOn: new Date(tx.timestampMs).toLocaleString(),
    transactionId: showAsPending ? "Pending" : truncateMiddle(tx.id, 12),
    state: showAsPending
      ? { kind: "pending", progress: 0.3, timeRemaining: "3 minutes remaining..." }
      : isTerminal && tx.highLevelStatus === "cancelled"
        ? { kind: "cancelled" }
        : isTerminal && tx.highLevelStatus === "replaced"
          ? { kind: "replaced" }
          : { kind: "completed" },
    steps: [],
    // C3 (cancel-tx review): preserve the row's per-tx visibility flag +
    // leg classification on the detail DTO so the SwiftUI sheet's Cancel
    // affordance renders. `remediation` mirrors the
    // `useActivityRowRemediation` hook output.
    leg: tx.legKind,
    // Forward the original tx flow kind onto
    // the detail DTO so SwiftUI surfaces (CancelConfirmSheet,
    // TxRaceTerminalPill, eligibilityMicrocopy) can render kind-aware copy.
    flowKind: tx.flowKind,
    canShowCancel: tx.canShowCancel,
    remediation,
    // forward synth-row identifying fields so the detail sheet mount
    // gate keeps the sheet open for pre-submit rows (txHash === "").
    queueId: tx.queueId,
    operationId: tx.operationId,
    // high-level pill string. Race-terminal state (`mined-as-replacement`
    // / `cancelled-local`) is layered onto this in `TxDetailWithRemediation`
    // because that information lives in the remediation hook.
    highLevelStatus: tx.highLevelStatus,
    paylink: tx.paylink,
    // NOTE: the "Cancel link" CTA (`bottomAction: "cancelReclaim"` →
    // `PaylinkRefundController`) is intentionally NOT emitted yet. The escrow
    // only lets the sender reclaim a link once it has EXPIRED (the contract
    // sets `from_claimable = creation`, so the pre-claim grace path never
    // applies), and expiry isn't detectable client-side. The refund wiring is
    // built but held until the contract supports cancelling an active link —
    // see PaylinkRefundController.tsx. Until then the modal is view-only.
  }
}

const depositStore = DepositStorage.get(asyncStorageAdapter)
const withdrawalStore = WithdrawalStorage.get(asyncStorageAdapter)
const activityFeed = ActivityFeed.get(depositStore, withdrawalStore)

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
   * live `detailedStatus` for the row, sourced from `mergedTransactions`.
   * Re-rendered on every queue/storage tick so the cancel router sees the
   * up-to-date pre/post-submit state. Distinct from `baseDetail` (the
   * snapshot taken at sheet-open) — the snapshot can become stale across
   * stage transitions.
   */
  liveDetailedStatus: string | undefined
  /**
   * Live real `txHash` for the row, sourced from `mergedTransactions`.
   * Empty string until `patchTxHashForQueue` runs (after wallet.sendTx
   * returns). The hook uses this — NOT `originalTxHash`/`baseDetail.id`
   * — for the post-submit `proveCancel` call, because `id` is overloaded
   * as `txHash || queueId || timestamp` and during the MINING-pre-patch
   * window resolves to `queueId`, which `pendingTxStore.get` doesn't
   * match → silent `NoPendingTxRecord`.
   */
  liveTxHash: string | undefined
  /**
   * Forwarded from the consumer site so taps on bridge-content rows
   * (e.g., the "View on Etherscan" CTA in alpha's bridge tx detail)
   * reach the React-side handler without going through the remediation
   * wrapper's own state.
   */
  onOpenExplorer?: (event: { nativeEvent: { url: string } }) => void
  /**
   * Forwarded paylink share callbacks. Only fire for paylink-kind rows
   * (where the SwiftUI sheet renders the share section). Other transfer
   * rows render the generic detail layout, where the share section is
   * unmounted and these callbacks never fire.
   */
  onCopyLink?: () => void
  onShareLink?: () => void
  onRefund?: () => void
  /**
   * Forwarded from the consumer. Fires when the user taps the
   * contact-identity hero on a contact-bearing tx-detail. Only
   * meaningful when `baseDetail.contact` is set.
   */
  onShowContact?: () => void
}) {
  const {
    baseDetail,
    originalTxHash,
    wallet,
    onClose,
    liveDetailedStatus,
    liveTxHash,
    onOpenExplorer,
    onCopyLink,
    onShareLink,
    onRefund,
    onShowContact,
  } = props
  const txLifecycleService = TxLifecycleService.getInstance()
  const remediation = useActivityRowRemediation(originalTxHash, {
    wallet,
    txLifecycleService,
    row: {
      canShowCancel: baseDetail.canShowCancel === true,
      // `submittedAt` is informational only on the hook side — the
      // visibility flag above is the load-bearing input.
      submittedAt: 0,
      // thread the synth-row identifying fields so the hook can detect
      // pre-submit eligibility and route the cancel router off-chain. The
      // `detailedStatus` here comes from `liveDetailedStatus` so cancel-router
      // reads see the up-to-date stage, not the stale sheet-open snapshot.
      // `txHash` is also live so post-submit cancel uses the real hash
      // patched by `patchTxHashForQueue`, not the queueId from `id`.
      synthRow:
        baseDetail.queueId !== undefined
          ? {
            queueId: baseDetail.queueId,
            operationId: baseDetail.operationId,
            detailedStatus: liveDetailedStatus,
            txHash: liveTxHash,
          }
          : undefined,
    },
  })

  // dropped the four-row stage feed for transfer-
  // kind rows. The in-flow modal owns the proving UX now; the detail sheet
  // stays terminal-focused. Bridge-kind rows still populate `steps` via
  // `buildBridgeTxDetailDTO`, which is unaffected.

  // Mirror the hook output onto the wire DTO. The native side renders
  // `remediation.inFlight` / `remediation.terminal` directly off this.
  // Carry `leg` and `reason`
  // through to the native terminal DTO. SwiftUI uses `leg` to pick the
  // replacement-vs-original copy and `reason` for submit-error
  // detail. Defaults: leg falls back to baseDetail.leg (the row's own
  // kind from `transformTransactions`); reason is undefined for non
  // submit-error terminals.
  // layer race-terminal state onto the high-level pill so a post-submit
  // on-chain cancel reads "Cancelled". The `detailedStatus`-derived pill
  // from `buildTxDetailDTO` covers the steady-state cases; this overrides
  // only when the remediation hook sees a race terminal.
  const layeredHighLevelStatus = useMemo<NativeTxDetailDTO["highLevelStatus"]>(() => {
    const t = remediation.terminalState
    if (t === "mined-as-replacement" || t === "cancelled-local") return "cancelled"
    return baseDetail.highLevelStatus
  }, [baseDetail.highLevelStatus, remediation.terminalState])

  const detailWithRemediation = useMemo<NativeTxDetailDTO>(
    () => ({
      ...baseDetail,
      // only clear `steps` for transfer-kind
      // rows — the modal owns proving UX for those. Bridge-kind rows
      // (deposit/withdrawal) populate `steps` from `buildBridgeTxDetailDTO`
      // and need them preserved so the SwiftUI detail sheet can render
      // L1/L2 phase tracking. Withdraw rows pass through this wrapper
      // because the mount gate admits them; an unconditional `steps:[]`
      // here would erase their bridge phase feed. Paylink + incomingRequest
      // collapse to transferSent/transferReceived in the kindMap, so the
      // two-kind check is sufficient.
      steps:
        baseDetail.kind === "transferSent" || baseDetail.kind === "transferReceived"
          ? []
          : baseDetail.steps,
      // VISIBILITY vs ACTION-ELIGIBILITY split:
      //
      // The transform-layer `canShowCancel` (from
      // `computeRowVisibilityFlags`) is the coarse VISIBILITY flag — true
      // for any in-flight pending send synth row, regardless of which
      // exact phase (pre-submit prove, post-submit MINING, etc.). This
      // keeps the Cancel button visible across the entire pending
      // lifetime so the user has a continuous affordance.
      //
      // The hook's `remediation.canCancel` is the precise
      // ACTION-ELIGIBILITY signal — it gates the actual `requestCancel`
      // callback. The SwiftUI sheet doesn't read this directly; instead,
      // the hook's `requestCancel` is wired to the button via
      // `onRequestRowCancel` and bails internally when neither
      // pre-submit nor post-submit eligibility passes (see
      // `useActivityRowRemediation` for the op-id and PendingTxRecord
      // checks).
      //
      // Trade-off: in the brief MINING-with-empty-txHash transient
      // (between `provingProgress.emitStageStart(Mining)` and
      // `patchTxHashForQueue` writing the real hash, ~hundreds of ms),
      // the button is visible but the action is inert — neither branch
      // can route safely (off-chain prove is past the cancel boundary,
      // on-chain RBF needs the real txHash). Acceptable per the user's
      // "Cancel button should stay; functionality should shift" spec.
      highLevelStatus: layeredHighLevelStatus,
      remediation: {
        inFlight: remediation.inFlight === "cancel" ? "cancel" : null,
        // Drives the SwiftUI button↔spinner toggle. Without
        // this the activity-row Cancel button stayed tappable mid-prove and
        // the user could double-tap. With it, `inFlightStatusView` renders
        // ("Preparing cancellation…" / "Cancelling…") and the buttons hide.
        provingPhase: remediation.provingPhase ?? null,
        // Optimistic mined-as-original: the moment the row terminalizes
        // SUCCESS AND a race was attempted (persisted record exists →
        // `terminalLeg` set), we already know the race definitively lost.
        // Once the original mines on chain, the replacement nullifier is
        // spent — the replacement tx WILL drop. The race classifier
        // (handleRace) will eventually write `terminalState =
        // "mined-as-original"`, but there's a small render-cycle gap
        // where SUCCESS shows but the explanatory pill ("Payment went
        // through. Cancellation didn't make it in time.") hasn't
        // appeared yet. Show it optimistically — when the classifier
        // later writes the same value, the existing branch takes over
        // with the same shape, no flicker.
        terminal: remediation.terminalState
          ? {
            state: mapTerminalForNative(remediation.terminalState),
            // Use the persisted race
            // kind so terminal copy renders the replacement leg even after
            // `inFlight` goes null. `inFlight` is the in-flight indicator
            // and is correctly null once the race is terminal — using it
            // would make every terminal row look like a regular send.
            leg: remediation.terminalLeg ?? baseDetail.leg,
            // Pass flowKind so the SwiftUI
            // pill renders flow-aware copy.
            flowKind: baseDetail.flowKind,
            reason: remediation.errorReason,
          }
          : remediation.terminalLeg !== undefined && baseDetail.highLevelStatus === "successful"
            ? {
              state: "minedAsOriginal" as const,
              leg: remediation.terminalLeg,
              flowKind: baseDetail.flowKind,
              reason: undefined,
            }
            : null,
        transitionalCopy: friendlyTransitionalCopy(
          remediation.transitionalSignal,
          (remediation.inFlight ?? remediation.terminalLeg) === "cancel" ? "cancel" : undefined,
        ),
        originalStillPending: remediation.isStillPending,
        // Surface the cancel tx hash so the SwiftUI
        // detail sheet can render a "Cancelled by Tx ID" info row. Only
        // non-empty for terminal cancel races that actually submitted a
        // replacement leg.
        replacementTxHash: remediation.replacementTxHash,
        // Gate the
        // confirmation-sheet fee copy on the actual fee path. Under
        // `USE_SPONSOR_FPC` the sponsor pays the prove fee → $0 to user.
        // Off sponsor-FPC (SponsorZk + Quote fallback) the user pays a
        // real fee — until we wire a real estimate, fall through to "—"
        // so the copy doesn't lie.
        cancelFeeEstimate: cancelFeeCopy(),
        // Precise eligibility flag so the
        // SwiftUI microcopy ("You can cancel until your payment mines.")
        // gates on actual eligibility instead of the coarse visibility
        // flag. Buttons stay on the visibility flag for continuous
        // affordance per the activity-row visibility-vs-action split.
        canCancel: remediation.canCancel,
      },
    }),
    [baseDetail, remediation, layeredHighLevelStatus],
  )

  const detailJson = useMemo(() => JSON.stringify(detailWithRemediation), [detailWithRemediation])

  const onRequestRowCancel = useCallback(() => {
    remediation
      .requestCancel()
      .catch((err) => console.error("[Cancel] requestCancel rejected (unhandled)", err))
  }, [remediation, baseDetail.operationId, baseDetail.queueId, liveDetailedStatus, liveTxHash])

  return (
    <NativeTxDetailView
      style={StyleSheet.absoluteFill}
      pointerEvents="auto"
      detail={detailJson}
      onClose={onClose}
      onRequestRowCancel={onRequestRowCancel}
      onOpenExplorer={onOpenExplorer}
      onCopyLink={onCopyLink}
      onShareLink={onShareLink}
      onRefund={onRefund}
      onShowContact={onShowContact}
    />
  )
}

/**
 * Map a `TxRaceTransitionalSignal` to user-facing copy for the SwiftUI
 * `inFlightStatusView`. The polling loop emits these on per-tick observations
 * that aren't yet terminal. Earlier we returned `null` for the
 * `replacement-tx-*` signals on the assumption they resolve in one tick,
 * but these signals can persist (the original may stay pending and the
 * replacement leg may be
 * genuinely dead). Suppressing then leaves the sheet stuck on the generic
 * "Cancelling…" copy with no indication that the cancellation died.
 *
 * Resolution: return honest copy for every signal. The brief-flicker case
 * shows a non-alarming line for one tick before terminal classification
 * lands; the persistent case stays visible so the user can see something
 * is happening / went wrong.
 */
/**
 * Confirmation-sheet fee copy for the Cancel modal. Gated on the active fee
 * path: under USE_SPONSOR_FPC the sponsor pays the prove fee so the user-
 * facing cost is $0. Off sponsor-FPC we don't yet compute a quoted estimate
 * client-side, so return the "—" placeholder rather than lie about being
 * free.
 */
function cancelFeeCopy(): string {
  return USE_SPONSOR_FPC ? "Free (sponsored)" : "—"
}

function friendlyTransitionalCopy(
  signal: import("@obsidion/proving-progress").TxRaceTransitionalSignal | undefined,
  leg?: "cancel",
): string | null {
  switch (signal) {
    case "original-reverted":
      return "Payment reverted on chain — checking cancellation outcome…"
    // The `replacement-tx-*` signals
    // are noisy and often misleading. They fire when the replacement tx is
    // briefly observed as dropped/reverted in the mempool — which can
    // happen *because* the replacement got included in a block (some nodes
    // mark mined txs as "no longer in mempool" → reads as dropped). Use
    // neutral verification copy honest for both the wins and genuinely-
    // failed cases.
    case "replacement-tx-reverted":
    case "replacement-tx-dropped":
      if (leg === "cancel") return "Checking cancellation outcome…"
      // Defensive fallback — race ended between check and render, or
      // `useTxRace` cleared the signal alongside leg state.
      return "Checking outcome…"
    case "rpc-issue":
      return "Network issue — retrying…"
    case undefined:
      return null
  }
}

/**
 * Map the SDK's kebab-case terminal state names onto the native side's
 * camelCase enum values (mirrors `NativeRowTerminalDTO['state']`).
 */
function mapTerminalForNative(
  terminal: import("@obsidion/proving-progress").TxRaceTerminalState,
):
  | "cancelledLocal"
  | "minedAsReplacement"
  | "minedAsOriginal"
  | "alreadyMinedSkip"
  | "bothFailed"
  | "submitError" {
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
  const router = useRouter()
  const walletConnect = useWalletConnect()
  const { setTabBarHidden } = useBottomSheet()

  // Creator-side refund for the "Reclaim funds" CTA on the paylink detail
  // sheet routes through the shared `RefundFlowProvider`
  const { startRefund } = useRefundFlow()
  const requestResult = useRequestResult()
  const paymentRequests = usePaymentRequests()
  // Minute tick so a request crossing `expiresAt` drops out of the feed
  // without a storage change to trigger a recompute.
  const nowTick = useMinuteTick()

  const contactsDirectoryForTx = useContactsDirectory()
  const { lookupByAddress } = contactsDirectoryForTx
  const resolveTag = useCallback((addr: string) => lookupByAddress(addr)?.tag, [lookupByAddress])
  // Row-avatar resolver — emits the contact's display name + a stable
  // colour gradient seeded on the row id so the list-row avatar matches
  // the tx-details / contact-profile hero rendered later. The lookup
  // tolerates both address- and tag-shaped counterparties — receive rows
  // typically carry `tx.from` as a tag (e.g. `"joetest2"`) rather than an
  // L2 hex address, so an address-only resolver would miss them and the
  // row would fall back to the brand-gradient circle (no initial).
  const resolveContactAvatar = useCallback(
    (value: string) => {
      const row = resolveContactByCounterparty(value, contactsDirectoryForTx)
      if (!row) return undefined
      return { name: row.name, colorHex: avatarColorsForTag(row.id) }
    },
    [contactsDirectoryForTx],
  )

  // Deposit-row label resolver: find the saved L1 wallet contact by funding
  // address and use its label when it's a real one (not "External Wallet"), so
  // a deposit from a saved wallet reads with the user's label instead of the
  // generic placeholder — matching the withdrawal side. See `WalletLabelResolver`.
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

  const [deposits, setDeposits] = useState<DepositRecord[]>(() => depositStore.list())
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>(() => withdrawalStore.list())
  const [feedItems, setFeedItems] = useState<ActivityItem[]>(() => activityFeed.list())
  const [activeFilter, setActiveFilter] = useState<ActivityFilter | null>(null)
  const [selectedTx, setSelectedTx] = useState<NativeTxDetailDTO | null>(null)

  // subscribe to the wallet's persistent pending-tx store so the
  // `canShowCancel` flag hides the moment a record is TTL-evicted or
  // terminal-removed. Prefer the wallet's injected store
  // (re-evaluates when the wallet appears post-boot) over the singleton
  // accessor — the empty-deps `useMemo` capture used to be sticky:
  // if the singleton wasn't ready at first render, `usePendingTxList`
  // would never resubscribe and `pendingTxHashes` stayed empty forever.
  const pendingTxStore =
    (obsidionWallet as ObsidionWallet | null)?.pendingTxStore ??
    getPendingTxStoreSingletonOrUndefined()
  const pendingRecords = usePendingTxList(pendingTxStore)
  const pendingTxHashes = useMemo<ReadonlySet<string>>(
    () => new Set(pendingRecords.map((r) => r.txHash.toLowerCase())),
    [pendingRecords],
  )
  // H1: per-hash record map so threshold math uses node-submit time.
  const pendingRecordsByHash = useMemo<ReadonlyMap<string, PendingTxRecord>>(() => {
    const m = new Map<string, PendingTxRecord>()
    for (const r of pendingRecords) m.set(r.txHash.toLowerCase(), r)
    return m
  }, [pendingRecords])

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

  const { currentWalletIdentity } = useUserProfile()
  // Requester identity for the share re-mint — mirrors PaymentLandingScreen's
  // `currentUserTag` derivation.
  const currentUserTag =
    currentWalletIdentity.tag || normalizeTag(currentWalletIdentity.handle) || "you"

  const visibleDeposits = useMemo(
    () => deposits.filter((d) => d.phase !== "awaiting_funds" && d.phase !== "expired"),
    [deposits],
  )
  const terminalFlashTick = useBridgeTerminalFlashTick(visibleDeposits, withdrawals)

  const mergedTransactions = useMemo(() => {
    // `Date.now()` is evaluated on every memo recompute. The driving
    // tick comes from `useTransactions`' 3s refresh, the
    // `pendingTxStore.onUpdated` subscription via `usePendingTxList`, AND
    // `terminalFlashTick` (alpha's bridge terminal-flash scheduler). All
    // fire while a row is in-flight, so any time-based visibility
    // threshold (e.g. CANCEL_VISIBLE_THRESHOLD_MS) is crossed within one
    // refresh window of becoming eligible. No dedicated interval needed.
    const now = Date.now()
    const inFlightDeposits = transformInFlightDeposits(
      visibleDeposits,
      now,
      resolveContactAvatar,
      resolveWalletLabel,
    )
    const inFlightWithdrawals = transformInFlightWithdrawals(withdrawals, now, resolveContactAvatar)
    return [
      ...transformPaymentRequests(paymentRequests.requests, { now: nowTick }),
      ...transformTransactions(transactions, resolveTag, {
        pendingTxHashes,
        pendingRecordsByHash,
        now,
        resolveContactAvatar,
      }),
      ...applyBridgeInFlightState(
        transformDeposits(visibleDeposits, resolveContactAvatar, resolveWalletLabel),
        inFlightDeposits,
      ),
      ...applyBridgeInFlightState(
        transformWithdrawals(withdrawals, resolveContactAvatar),
        inFlightWithdrawals,
      ),
    ]
  }, [
    transactions,
    visibleDeposits,
    withdrawals,
    pendingTxHashes,
    pendingRecordsByHash,
    terminalFlashTick,
    resolveTag,
    resolveContactAvatar,
    resolveWalletLabel,
    paymentRequests.requests,
    nowTick,
  ])

  const nativeTransactions = useMemo(() => JSON.stringify(mergedTransactions), [mergedTransactions])

  const findFeedRow = useCallback(
    (id: string) => mergedTransactions.find((t) => t.id === id),
    [mergedTransactions],
  )
  const { onTransactionAction } = useRequestRowActions({
    userTag: currentUserTag,
    findRow: findFeedRow,
    startRefund,
  })

  // Re-derive the open detail-sheet DTO on every render so status writebacks
  // (Pending → Successful, L2 confirmed → Proven, etc.) flip the sheet live
  // without the user having to close and reopen it.
  //
  // Two re-derivation paths, keyed off `selectedTx.kind`:
  //
  // - Bridge rows (deposit/withdrawal): look the record back up in
  //   `deposits`/`withdrawals` and rebuild via `buildBridgeTxDetailDTO` so
  //   alpha's bridge-specific fields (`infoRows`, `steps`, `bottomAction`,
  //   `explorerUrl`, phase-driven `state.progress` + `timeRemaining`)
  //   survive the re-derive. Routing a bridge row through `buildTxDetailDTO`
  //   below would silently strip those fields and the sheet would render the
  //   token/faucet default (Created on + Transaction ID only).
  //
  // - Token/faucet transfer rows: match by operationId (set once at
  //   recordPreSubmitSendRow, survives both the txHash patch and the
  //   completeTransaction queueId clear), then queueId (cleared by
  //   completeTransaction), then id (txHash-derived for completed rows,
  //   queueId-derived for pre-hash synth rows — flips mid-flight when
  //   patchTxHashForQueue runs). If the row has dropped out of
  //   `mergedTransactions` entirely (terminal + evicted), keep the frozen
  //   snapshot so the sheet doesn't go blank.
  const liveSelectedTx = useMemo(() => {
    if (!selectedTx) return null
    // The re-derive rebuilds the DTO from the underlying record so the
    // sheet's phase/state stays live as the bridge advances. Each rebuild
    // must re-apply the contact enrichment too — otherwise the
    // `contact` + `heroSubtitleOverride` fields set in
    // `handleTransactionTap` get wiped on the first re-render and the
    // SwiftUI hero falls back to the arrow icon.
    if (selectedTx.kind === "deposit") {
      const d = deposits.find(
        (record) => record.depositAddress.toLowerCase() === selectedTx.id.toLowerCase(),
      )
      if (!d) return selectedTx
      return enrichTxDetailWithContact(
        buildBridgeTxDetailDTO({ kind: "deposit", record: d }),
        d.fundingFromAddress ?? d.walletAddress,
        contactsDirectoryForTx,
      )
    }
    if (selectedTx.kind === "withdrawal") {
      // Match by ANY of the
      // three identifiers the row could have been opened with. The sheet
      // can be opened pre-Mining (id = localId, no l2TxHash on the
      // record) and then `detailedStatusOff` patches `l2TxHash` —
      // after which the bridge DTO's id flips from localId to l2TxHash.
      // A single `record.l2TxHash ?? record.localId === selectedTx.id`
      // lookup loses the match across that transition because the live
      // record now uses l2TxHash but the captured snapshot still uses
      // localId. The OR fallback below catches both ends.
      const w = withdrawals.find(
        (record) =>
          (record.l2TxHash !== undefined && record.l2TxHash === selectedTx.id) ||
          record.localId === selectedTx.id ||
          (selectedTx.queueId !== undefined && record.localId === selectedTx.queueId),
      )
      if (!w) return selectedTx
      return enrichTxDetailWithContact(
        buildBridgeTxDetailDTO({ kind: "withdrawal", record: w }),
        w.recipient,
        contactsDirectoryForTx,
      )
    }
    const live = mergedTransactions.find((t) => {
      if (selectedTx.operationId && t.operationId === selectedTx.operationId) return true
      if (selectedTx.queueId && t.queueId === selectedTx.queueId) return true
      if (selectedTx.id && t.id === selectedTx.id) return true
      return false
    })
    if (!live) return selectedTx
    return enrichTxDetailWithContact(
      buildTxDetailDTO(live, selectedTx.remediation),
      undefined,
      contactsDirectoryForTx,
    )
  }, [selectedTx, mergedTransactions, deposits, withdrawals, contactsDirectoryForTx])

  const selectedTxJson = useMemo(
    () => (liveSelectedTx ? JSON.stringify(liveSelectedTx) : ""),
    [liveSelectedTx],
  )

  // ── Manual transfer overlay ───────────────────────────────────────────

  const [showManualTransfer, setShowManualTransfer] = useState(false)
  const [manualIsGenerating, setManualIsGenerating] = useState(false)

  // Single-writer tab-bar sync — hide the tab bar while the Onchain
  // Deposit revival modal or the transaction-detail sheet is presented
  // over the Activity list.
  useEffect(() => {
    const shouldHide = showManualTransfer || selectedTx !== null
    setTabBarHidden(shouldHide)
    return () => setTabBarHidden(false)
  }, [showManualTransfer, selectedTx, setTabBarHidden])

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
    router.back()
  }, [router])

  const handleTransactionTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id
      if (paymentRequests.findById(id)) return // request rows act via their buttons only

      const deposit = deposits.find((d) => d.depositAddress.toLowerCase() === id.toLowerCase())
      if (deposit) {
        const dto = buildBridgeTxDetailDTO({ kind: "deposit", record: deposit })
        setSelectedTx(
          enrichTxDetailWithContact(
            dto,
            deposit.fundingFromAddress ?? deposit.walletAddress,
            contactsDirectoryForTx,
          ),
        )
        return
      }
      const withdrawal = withdrawals.find((w) => (w.l2TxHash ?? w.localId) === id)
      if (withdrawal) {
        const dto = buildBridgeTxDetailDTO({ kind: "withdrawal", record: withdrawal })
        setSelectedTx(enrichTxDetailWithContact(dto, withdrawal.recipient, contactsDirectoryForTx))
        return
      }

      // Token/faucet transfer rows open the new TxDetail overlay.
      const tx = mergedTransactions.find((t) => t.id === id)
      if (tx) {
        // Best-effort single-row claim recheck for a tapped paylink (R2
        // on-demand). Fire-and-forget: the isClaimed write -> transactionsUpdated
        // path refreshes the open sheet's pill without blocking the open.
        if ("emailPaymentAction" in tx && tx.txHash) recheckPaylinkClaim(tx.txHash)
        const dto = buildTxDetailDTO(tx)
        setSelectedTx(enrichTxDetailWithContact(dto, undefined, contactsDirectoryForTx))
      }
    },
    [deposits, withdrawals, mergedTransactions, contactsDirectoryForTx, paymentRequests.findById],
  )

  // Fires when the user taps the contact-identity hero in the tx-detail
  // sheet. Closes the tx-detail and navigates to the payments tab with
  // `?openContactId=<id>`; the payments handler resolves the contact via
  // `contactsDirectory.lookup` and opens its chat. Works for both L2
  // contacts (transfer rows) and L1 wallet contacts (deposit/withdrawal
  // rows) — `lookup(idOrTag)` matches on either side.
  const handleTxDetailShowContact = useCallback(() => {
    const contactId = selectedTx?.contact?.id
    setSelectedTx(null)
    if (!contactId) return
    router.navigate({ pathname: "/(tabs)/payments", params: { openContactId: contactId } })
  }, [selectedTx, router])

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

  // Copy/share the `https://paylink.zk.money/claim#…` universal link.
  const handlePaylinkCopy = useCallback(async () => {
    const url = liveSelectedTx?.paylink?.claimURL
    if (!url) return
    await setSecureClipboardString(deeplinkPaylinkUrl(url))
  }, [liveSelectedTx])

  const handlePaylinkShare = useCallback(async () => {
    const url = liveSelectedTx?.paylink?.claimURL
    if (!url) return
    await Share.share({ message: url })
  }, [liveSelectedTx])

  // Creator-side refund from the paylink detail sheet's "Reclaim funds" CTA.
  const handleRefundFromActivity = useCallback(() => {
    const url = liveSelectedTx?.paylink?.claimURL
    const amount = liveSelectedTx?.amountFormatted ?? ""
    if (!url) return
    startRefund(url, amount, { onConfirmed: () => setSelectedTx(null) })
  }, [liveSelectedTx, startRefund])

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
      await setSecureClipboardString(address)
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
    if (!currentWalletIdentity.tag) {
      Alert.alert(
        "Error",
        "Tag not ready yet. Please wait for account setup to complete and try again.",
      )
      return
    }
    setManualIsGenerating(true)
    try {
      const deposit = await walletConnect.generateDepositAddress(currentWalletIdentity.tag)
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
  }, [walletConnect, currentWalletIdentity])

  const showTxDetail = selectedTx !== null

  // Drop the empty-deps useMemo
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

  // mount gate widened to admit `withdrawal` rows alongside the existing
  // transferSent / transferReceived. Paylink rows already pass under
  // `transferSent` via the kindMap (outgoingLink → transferSent). Withdraw
  // rows project to `withdrawal`; the cancel-eligible window is the
  // pre-L2-mine `phase: "submitting"` slice carried in the synth-row fields.
  const isTransferKind =
    liveSelectedTx !== null &&
    (liveSelectedTx.kind === "transferSent" ||
      liveSelectedTx.kind === "transferReceived" ||
      liveSelectedTx.kind === "withdrawal")
  const hasLivePendingRecord =
    isTransferKind && pendingTxHashes.has((liveSelectedTx?.id ?? "").toLowerCase())
  const hasActiveSynthRow =
    isTransferKind &&
    typeof liveSelectedTx?.queueId === "string" &&
    activeQueueIds.has(liveSelectedTx.queueId)
  // Keep the remediation-aware sheet mounted past the terminal flip to
  // `cancelled` / `replaced` so the live `TxRaceStorage` record (with
  // `replacementTxHash`, `terminalKind`, etc.) reaches SwiftUI's
  // `defaultInfoRows()` and `TxRaceTerminalPill`. Without this, the sheet
  // unmounts the moment `state.kind` leaves `"pending"`, the fallback
  // `<NativeTxDetailView>` mounts with the FROZEN `selectedTx.remediation`
  // snapshot from the tap-time, and the post-terminal "Cancelled by Tx ID"
  // row never appears even though the pill correctly flips to "Cancelled".
  //
  // EXTENDED for the `mined-as-original` case (race-lost): when the
  // original wins the race, `writeTerminalToTransactionStorage` writes
  // status `success` which the activity-tab transform maps to
  // `state.kind === "completed"` (around line 345). Without the
  // race-record check below, the remediation-aware sheet unmounts and
  // the user never sees the "Payment went through. Cancellation didn't
  // make it in time." pill that explains the race outcome. Reading
  // TxRaceStorage synchronously catches this — the activity feed
  // re-renders after the terminal write, so the gate evaluates with the
  // race record present.
  const hasTxRaceRecord = (() => {
    if (!liveSelectedTx?.id) return false
    try {
      return TxRaceStorage.get().get(liveSelectedTx.id) !== null
    } catch {
      // TxRaceStorage singleton not bootstrapped yet (boot races) —
      // treat as no record. Mount-gate falls through to the existing
      // pending / cancelled / replaced branches.
      return false
    }
  })()
  const isTerminalRaceState =
    liveSelectedTx?.state.kind === "cancelled" ||
    liveSelectedTx?.state.kind === "replaced" ||
    (liveSelectedTx?.state.kind === "completed" && hasTxRaceRecord)
  // Bridge-DTO withdraw rows have their
  // own `canShowCancel` flag (set by `buildWithdrawalDetail` based on
  // phase + l2TxHash) but the activeQueueIds set only tracks
  // TransactionStorage rows — withdraw queueIds (wdraw_*) live in
  // WithdrawalStorage and never appear there. Without admitting
  // `liveSelectedTx.canShowCancel` here, the mount gate blocks
  // `<TxDetailWithRemediation>` for withdraw rows and the on-chain
  // Cancel button never renders (the bare NativeTxDetailView only
  // renders Cancel from `detail.remediation`, which the wrapper sets).
  // For transfer-kind rows, `canShowCancel` already implies
  // `hasPendingRecord` via `computeRowVisibilityFlags`, so this admit
  // is redundant-but-harmless for them.
  const remediationOriginalTxHash =
    liveSelectedTx !== null &&
      isTransferKind &&
      ((liveSelectedTx.state.kind === "pending" &&
        (hasLivePendingRecord || hasActiveSynthRow || liveSelectedTx.canShowCancel === true)) ||
        isTerminalRaceState)
      ? liveSelectedTx.id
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
        onTransactionAction={onTransactionAction}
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
          remediation-aware sheet so Cancel lands on the hook.
          Otherwise (deposits/withdrawals/closed) fall back to the plain
          non-remediation sheet. The lifecycle service singleton is
          acquired by the inner component so a post-boot attach is
          observed without a re-mount dance here. */}
      {showTxDetail && remediationOriginalTxHash && obsidionWallet ? (
        <TxDetailWithRemediation
          baseDetail={liveSelectedTx as NativeTxDetailDTO}
          originalTxHash={remediationOriginalTxHash}
          wallet={obsidionWallet as ObsidionWallet}
          onClose={handleTxDetailClose}
          onOpenExplorer={handleOpenExplorer}
          onCopyLink={handlePaylinkCopy}
          onShareLink={handlePaylinkShare}
          onRefund={handleRefundFromActivity}
          onShowContact={handleTxDetailShowContact}
          // read the live detailedStatus + real txHash from the most
          // recent merge so the cancel router sees the up-to-date stage
          // AND uses the real txHash patched by `patchTxHashForQueue` (not
          // the queueId masquerading as `id` during the MINING-pre-patch
          // window).
          liveDetailedStatus={
            (liveSelectedTx as NativeTxDetailDTO).queueId !== undefined
              ? mergedTransactions.find(
                (t) => t.queueId === (liveSelectedTx as NativeTxDetailDTO).queueId,
              )?.detailedStatus
              : undefined
          }
          liveTxHash={
            (liveSelectedTx as NativeTxDetailDTO).queueId !== undefined
              ? mergedTransactions.find(
                (t) => t.queueId === (liveSelectedTx as NativeTxDetailDTO).queueId,
              )?.txHash
              : undefined
          }
        />
      ) : (
        <NativeTxDetailView
          style={StyleSheet.absoluteFill}
          pointerEvents={showTxDetail ? "auto" : "none"}
          detail={selectedTxJson}
          onClose={handleTxDetailClose}
          onOpenExplorer={handleOpenExplorer}
          onCopyLink={handlePaylinkCopy}
          onShareLink={handlePaylinkShare}
          onRefund={handleRefundFromActivity}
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
