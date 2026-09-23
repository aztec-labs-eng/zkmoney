import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { View, StyleSheet, Share, Linking } from "react-native"
import { useFocusEffect, useRouter } from "expo-router"
import { setSecureClipboardString } from "../../modules/secure-clipboard"
import {
  useAccountContext,
  useTransactions,
  useSyncCatchingUp,
  Transaction,
  TokenTransaction,
  FaucetTransaction,
  PaylinkTransaction,
} from "@obsidion/front-core"
import { PaylinkActionEnum } from "@obsidion/core/constants"
// QueueStatus is the SDK enum (re-exported from `@obsidion/core/constants`).
// Importing from core/constants directly here so the activity.tsx test path
// doesn't drag the full SDK source through `@obsidion/contracts`'s
// codegen-artifact imports — see ci-mobile.yml: CI only builds
// `@obsidion/core`, and `@obsidion/contracts/dist` requires Noir codegen
// that CI doesn't run.
import { QueueStatus } from "@obsidion/core/constants"
import {
  validateAddress,
  isZeroAddress,
  normalizeTag,
  depositAmounts,
  requestLinkedSipaAddresses,
  withoutPaidLinkReceives,
  type PaymentRequest,
  type TxContactDirectory,
} from "@obsidion/front-core"
import {
  NativeActivityView,
  NativeTxDetailView,
  NativeRequestResultSheetView,
  type ActivityFilter,
  type HomeTransactionKind,
  type NativeHomeTransactionAvatar,
  type NativeHomeTransactionDTO,
  type NativeTxDetailDTO,
} from "../../modules/native-ui"
import { truncateMiddle } from "@/utils/helpers"
import { avatarColorsForTag } from "../../src/utils/avatarColors"
import { l2ExplorerTxUrl } from "../../src/utils/explorer"
import { buildPaylinkHistoryDetail } from "@/utils/paylinkHistoryDetail"
import { recheckPaylinkClaim } from "@/backend/paylink/PaylinkClaimReconcilerMount"
import { asyncStorageAdapter } from "../../src/platform/adapters"
import { runReceiveCatchUp } from "../../src/backend/receiveCatchUp"
import {
  buildBridgeTxDetailDTO,
  enrichTxDetailWithContact,
  resolveContactByCounterparty,
} from "../../src/platform/bridge"
import {
  ActivityFeed,
  type ActivityItem,
  SIPADepositStore,
  type SIPADepositRecord,
  WithdrawalStorage,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { useBottomSheet } from "../../src/contexts/BottomSheetContext"
import { useContactsDirectory } from "../../src/hooks/useContactsDirectory"
import { useUserProfile } from "../../src/profile/useUserProfile"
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

const BRIDGE_TERMINAL_FLASH_MS = 1500

const SIPA_TERMINAL_PHASES = new Set<SIPADepositRecord["phase"]>(["claimed", "recovered", "failed"])

function terminalFlashKey(record: SIPADepositRecord): string | null {
  if (!SIPA_TERMINAL_PHASES.has(record.phase) || record.endTime == null) return null
  return `sipaDeposit:${record.sipaAddress}:${record.phase}:${record.endTime}`
}

export function useBridgeTerminalFlashTick(sipaDeposits: SIPADepositRecord[]): number {
  const [tick, setTick] = useState(0)
  const scheduledKeysRef = useRef<Set<string>>(new Set())
  const timeoutsRef = useRef<ReturnType<typeof setTimeout>[]>([])

  useEffect(() => {
    const now = Date.now()
    const scheduleRecord = (record: SIPADepositRecord) => {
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

    sipaDeposits.forEach(scheduleRecord)
  }, [sipaDeposits])

  useEffect(() => {
    return () => {
      timeoutsRef.current.forEach((timeout) => clearTimeout(timeout))
      timeoutsRef.current = []
      scheduledKeysRef.current.clear()
    }
  }, [])

  return tick
}

export function transformTransactions(
  transactions: Transaction[],
  resolveTag?: CounterpartyResolver,
  opts: {
    now: number
    /** Optional row-avatar resolver — see `ContactAvatarResolver`. When
     *  supplied, transfer rows whose counterparty resolves to a saved
     *  contact emit `avatar: { type: "contact", … }` so the row uses the
     *  same `GradientInitialAvatar` the tx-details hero renders. */
    resolveContactAvatar?: ContactAvatarResolver
  } = {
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
    // USD-pegged.
    const amountFormatted =
      isSend || isPaylinkCreate
        ? formatFiat(tx.token?.amount ?? 0, tx.token?.price ?? 0, "-")
        : formatFiat(tx.token?.amount ?? 0, tx.token?.price || 1, "+")

    const pending = tx.status === "pending"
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
    // non-success states (failed / cancelled) take precedence so they don't
    // look identical to successful rows. A created-but-unclaimed paylink
    // (the escrow create tx succeeded but no one has claimed or refunded yet)
    // carries "Unclaimed" so it reads as awaiting a claim on the list. Its
    // Cancel/Share actions live on the detail sheet.
    // Otherwise `phaseLabel` is undefined.
    const terminalNonSuccessLabel =
      highLevelStatus === "failed"
        ? "Failed"
        : highLevelStatus === "cancelled"
          ? "Cancelled"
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
      // Sent-paylink rows walk Pending (create tx mining) → Unclaimed (mined,
      // awaiting a claim) → settled (claimed / refunded / expired). Surface the
      // claim label only once the create tx has succeeded; while it's still
      // mining, leave phaseLabel unset so the `pending` flag renders "Pending".
      // Other kinds keep the terminal-non-success label.
      phaseLabel:
        highLevelStatus === "successful"
          ? paylinkDetail?.expirationStatus
          : terminalNonSuccessLabel,
      avatar,
      paylink: paylinkDetail ?? undefined,
      // Row actions (frame 7645-4792). Share is always available on a sent
      // paylink; Cancel (refund) whenever the escrow is reclaimable — inside
      // the creator's refund window or after expiry.
      actions: paylinkDetail
        ? [
            ...(paylinkDetail.refundEligible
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
      // Identifying fields for the open detail sheet's live-row lookup.
      // `queueId` survives the synth → real-hash patch; `txHash` is the
      // real on-chain hash (empty until `patchTxHashForQueue` runs),
      // distinct from the overloaded `id`.
      queueId: tx.queueId,
      operationId: tx.operationId,
      txHash: tx.txHash || undefined,
      detailedStatus: tx.detailedStatus,
      // pre-derived high-level pill, forwarded onto the detail DTO.
      highLevelStatus,
    }
  })
}

/**
 * map the row's `detailedStatus` to the high-level pill string the
 * detail sheet renders. Pure projection — derived once and forwarded; the
 * sheet does not own derivation.
 */
function deriveHighLevelStatus(args: {
  detailedStatus: string | undefined
  legacyStatus: "pending" | "success" | "failed"
}): "pending" | "successful" | "failed" | "cancelled" {
  switch (args.detailedStatus) {
    case QueueStatus.SUCCESS:
      return "successful"
    case QueueStatus.FAILED:
      return "failed"
    case QueueStatus.CANCELLED:
      return "cancelled"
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

// Row avatar for bridge deposit/withdrawal rows. Prefers the matched
// saved-contact identity (when one exists in `ContactStorage`) so the
// row's colour gradient lines up with the tx-details hero — both surfaces
// then share one seed (`contact.id`, which for L1 rows is
// `"l1:${provider}:${addr.toLowerCase()}"`). Without this alignment the
// row seeded on the raw `walletAddress.toLowerCase()` while the sheet
// seeded on the prefixed contact id, producing two different gradients
// for the same counterparty.
//
// Falls back to a bridge-record-only identity (wallet name + address as
// seed) when no contact matches — that happens only for transient
// pre-attestation deposits and arbitrary-address withdraws.
function bridgeAvatarFromWallet(
  walletName: string | undefined,
  walletAddress: string,
  resolveContactAvatar?: ContactAvatarResolver,
): NativeHomeTransactionAvatar {
  const matched = resolveContactAvatar?.(walletAddress)
  if (matched) {
    return { type: "contact", name: matched.name, colorHex: matched.colorHex }
  }
  return {
    type: "contact",
    name: walletName ?? "Wallet",
    colorHex: avatarColorsForTag(walletAddress.toLowerCase()),
  }
}

/** SIPA in-flight phases → the row's secondary line (mirrors bridgePhaseSubline). */
function sipaPhaseSubline(phase: SIPADepositRecord["phase"]): string | undefined {
  switch (phase) {
    case "funding":
      return "Waiting for L1 confirmation..."
    case "funded":
    case "broadcast":
      return "Detecting funds..."
    case "sweeping":
      return "Sweeping into Aztec..."
    case "pendingClaim":
      return "Claiming on Aztec..."
    case "recoverable":
      return "Needs recovery"
    case "claimed":
      return "Complete"
    case "recovered":
      return "Recovered"
    case "failed":
      return "Failed"
    default:
      return undefined
  }
}

/**
 * SIPA deposits as activity rows — same shape and copy as legacy deposit
 * rows (kind "deposit", "Stealth deposit" counterparty), phases projected
 * onto the row's pending/terminal vocabulary. `resolved` is hidden like the
 * legacy `awaiting_funds` (nothing observable yet).
 */
export function transformSipaDeposits(
  records: SIPADepositRecord[],
  resolveContactAvatar?: ContactAvatarResolver,
): NativeHomeTransactionDTO[] {
  return records
    .filter((r) => r.phase !== "resolved")
    .map((r) => {
      const isPending = r.phase !== "claimed" && r.phase !== "failed" && r.phase !== "recovered"
      return {
        id: r.sipaAddress,
        counterparty: "Stealth deposit",
        timestampMs: r.startTime,
        amountFormatted: formatFiat(Number(depositAmounts(r).netDisplay), 1, "+"),
        kind: "deposit" as const,
        pending: isPending,
        phaseLabel: sipaPhaseSubline(r.phase),
        avatar: bridgeAvatarFromWallet(
          r.walletName,
          r.walletAddress ?? r.sipaAddress,
          resolveContactAvatar,
        ),
      }
    })
}

/**
 * High-level pill projection for withdraw rows. Distinguishes cancel-driven
 * failures ("cancelled") from generic L1-redeem failures ("failed") via the
 * `cancelReason` field.
 */
function deriveWithdrawalHighLevelStatus(
  w: WithdrawalRecord,
): "pending" | "successful" | "failed" | "cancelled" {
  if (w.phase === "done") return "successful"
  if (w.phase === "recovered") return "cancelled"
  if (w.phase === "failed") {
    return w.cancelReason !== undefined ? "cancelled" : "failed"
  }
  return "pending"
}

/**
 * Terminal phase label for withdraw rows, branching on `cancelReason` so a
 * cancel renders as "Cancelled" rather than "Failed". Non-terminal phases have
 * no terminal label (the row shows as pending).
 */
function withdrawalTerminalPhaseLabel(w: WithdrawalRecord): string | undefined {
  if (w.phase === "done") return "Complete"
  if (w.phase === "recovered") return "Recovered"
  if (w.phase === "failed") {
    return w.cancelReason !== undefined ? "Cancelled" : "Failed"
  }
  return undefined
}

/**
 * Withdrawals as activity rows — "withdraw" kind, recipient counterparty.
 * Pending until the L1 release is observed (`done`) or a pre-mine error
 * (`failed`); the intermediate phases (`l2_mined` / `awaiting_proven` /
 * `finalizing_l1`) all read as pending.
 */
export function transformWithdrawals(
  withdrawals: WithdrawalRecord[],
  resolveContactAvatar?: ContactAvatarResolver,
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
      kind: "withdraw" as const,
      pending: isPending,
      phaseLabel: withdrawalTerminalPhaseLabel(w),
      avatar: bridgeAvatarFromWallet(w.recipientAlias, w.recipient, resolveContactAvatar),
      queueId: w.localId,
      operationId: w.operationId,
      txHash: w.l2TxHash,
      detailedStatus: w.detailedStatus,
      highLevelStatus: deriveWithdrawalHighLevelStatus(w),
    }
  })
}

function buildTxDetailDTO(tx: NativeHomeTransactionDTO): NativeTxDetailDTO {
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
    tx.highLevelStatus === "cancelled"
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
        : { kind: "completed" },
    steps: [],
    // Every row through this builder is an L2 tx (bridge rows route through
    // `buildBridgeTxDetailDTO`), so the Transaction ID row links to Aztec Scan.
    // Rows without a real hash (requests, pre-submit synths) get no link.
    explorerUrl: tx.txHash ? l2ExplorerTxUrl(tx.txHash) : undefined,
    // Identifying fields so the open sheet can find its live row across
    // the synth → real-hash patch.
    queueId: tx.queueId,
    operationId: tx.operationId,
    highLevelStatus: tx.highLevelStatus,
    paylink: tx.paylink,
    // Creator refunds ride the sheet's "Reclaim funds" CTA (`onRefund`), gated by
    // `paylink.refundEligible`; `bottomAction: "cancelReclaim"` is unused.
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

const sipaDepositStore = SIPADepositStore.get(asyncStorageAdapter)
// Pass the withdrawal store here too — `ActivityFeed.get` is first-call-wins,
// and this module-level call can run before the boot-site wiring in
// `app/_layout.tsx`. Seeding both sources at whichever call lands first keeps
// withdrawal rows in the feed regardless of evaluation order (baseline parity).
const activityFeed = ActivityFeed.get(sipaDepositStore, WithdrawalStorage.get(asyncStorageAdapter))

export default function ActivityTab() {
  const { obsidionAccount } = useAccountContext()
  const { transactions, refresh } = useTransactions(obsidionAccount)
  const syncing = useSyncCatchingUp()
  const router = useRouter()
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

  const [feedItems, setFeedItems] = useState<ActivityItem[]>(() => activityFeed.list())
  const [activeFilter, setActiveFilter] = useState<ActivityFilter | null>(null)
  const [selectedTx, setSelectedTx] = useState<NativeTxDetailDTO | null>(null)
  const [pullInFlight, setPullInFlight] = useState(false)

  // SIPA rows come from the feed (its only bridge source) — the
  // SIPADepositStore rides the ActivityFeed, so no separate store
  // subscription is needed here.
  const sipaDeposits = useMemo(
    () => feedItems.flatMap((item) => (item.kind === "bridge.sipaDeposit" ? [item.record] : [])),
    [feedItems],
  )

  // Withdrawals ride the same feed (WithdrawalStorage is its second bridge
  // source) — mine them out for the row transform + detail lookups.
  const withdrawals = useMemo(
    () => feedItems.flatMap((item) => (item.kind === "bridge.withdrawal" ? [item.record] : [])),
    [feedItems],
  )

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

  const terminalFlashTick = useBridgeTerminalFlashTick(sipaDeposits)

  const mergedTransactions = useMemo(() => {
    // `Date.now()` is evaluated on every memo recompute. The driving
    // tick comes from `useTransactions`' 3s refresh and
    // `terminalFlashTick` (the bridge terminal-flash scheduler); both
    // fire while a row is in-flight, so no dedicated interval is needed.
    const now = Date.now()
    const linkedSipas = requestLinkedSipaAddresses(paymentRequests.requests)
    return [
      ...transformPaymentRequests(paymentRequests.requests, { now: nowTick }),
      ...transformPaidLinkRows(paymentRequests.requests, sipaDeposits, transactions),
      ...transformTransactions(
        withoutPaidLinkReceives(transactions, paymentRequests.requests),
        resolveTag,
        {
          now,
          resolveContactAvatar,
        },
      ),
      ...transformSipaDeposits(
        // Recoverable deposits keep their row — it carries the only recovery affordance.
        sipaDeposits.filter(
          (record) =>
            record.phase === "recoverable" || !linkedSipas.has(record.sipaAddress.toLowerCase()),
        ),
        resolveContactAvatar,
      ),
      ...transformWithdrawals(withdrawals, resolveContactAvatar),
    ]
  }, [
    transactions,
    sipaDeposits,
    withdrawals,
    terminalFlashTick,
    resolveTag,
    resolveContactAvatar,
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
  // - Bridge rows (SIPA deposits — DTO kind "deposit", id = the SIPA
  //   address): look the record back up and rebuild via
  //   `buildBridgeTxDetailDTO` so the bridge-specific fields (`infoRows`,
  //   `steps`, `bottomAction`, `explorerUrl`, phase-driven `state.progress`
  //   + `timeRemaining`) survive the re-derive. Routing a bridge row through
  //   `buildTxDetailDTO` below would silently strip those fields and the
  //   sheet would render the token/faucet default.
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
      const s = sipaDeposits.find(
        (record) => record.sipaAddress.toLowerCase() === selectedTx.id.toLowerCase(),
      )
      if (!s) return selectedTx
      return enrichTxDetailWithContact(
        buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: s }),
        s.walletAddress,
        contactsDirectoryForTx,
      )
    }
    if (selectedTx.kind === "withdrawal") {
      const w = withdrawals.find(
        (record) =>
          (record.l2TxHash ?? record.localId).toLowerCase() === selectedTx.id.toLowerCase(),
      )
      if (!w) return selectedTx
      return enrichTxDetailWithContact(
        buildBridgeTxDetailDTO({ kind: "withdrawal", record: w }),
        w.recipient,
        contactsDirectoryForTx,
      )
    }
    if (selectedTx.kind === "paidRequestLink") {
      const request = paymentRequests.findById(selectedTx.id)
      const live = mergedTransactions.find((t) => t.id === selectedTx.id)
      if (!request || !live) return selectedTx
      return buildPaidLinkDetailDTO(request, live, transactions, contactsDirectoryForTx)
    }
    const live = mergedTransactions.find((t) => {
      if (selectedTx.operationId && t.operationId === selectedTx.operationId) return true
      if (selectedTx.queueId && t.queueId === selectedTx.queueId) return true
      if (selectedTx.id && t.id === selectedTx.id) return true
      return false
    })
    if (!live) return selectedTx
    return enrichTxDetailWithContact(buildTxDetailDTO(live), undefined, contactsDirectoryForTx)
  }, [
    selectedTx,
    mergedTransactions,
    sipaDeposits,
    withdrawals,
    contactsDirectoryForTx,
    paymentRequests.findById,
    transactions,
  ])

  const selectedTxJson = useMemo(
    () => (liveSelectedTx ? JSON.stringify(liveSelectedTx) : ""),
    [liveSelectedTx],
  )

  // Single-writer tab-bar sync — hide the tab bar while the
  // transaction-detail sheet is presented over the Activity list.
  useEffect(() => {
    const shouldHide = selectedTx !== null
    setTabBarHidden(shouldHide)
    return () => setTabBarHidden(false)
  }, [selectedTx, setTabBarHidden])

  // ── Callbacks ─────────────────────────────────────────────────────────

  const handleBack = useCallback(() => {
    router.back()
  }, [router])

  const handleRefresh = useCallback(async () => {
    if (pullInFlight) return
    setPullInFlight(true)
    try {
      // Advance the XMTP receive pipeline first so a just-received
      // transfer produces a row before storage is re-read.
      await runReceiveCatchUp()
      await refresh()
    } catch (err) {
      logger.warn("[Activity] pull-to-refresh failed:", err)
    } finally {
      setPullInFlight(false)
    }
  }, [pullInFlight, refresh])

  const handleTransactionTap = useCallback(
    (event: { nativeEvent: { id: string } }) => {
      const id = event.nativeEvent.id
      const request = paymentRequests.findById(id)
      if (request) {
        if (request.kind === "link" && request.status === "fulfilled") {
          const row = mergedTransactions.find((t) => t.id === id)
          if (!row) return
          setSelectedTx(buildPaidLinkDetailDTO(request, row, transactions, contactsDirectoryForTx))
        }
        return
      }

      const sipaDeposit = sipaDeposits.find((r) => r.sipaAddress.toLowerCase() === id.toLowerCase())
      if (sipaDeposit) {
        const dto = buildBridgeTxDetailDTO({ kind: "sipaDeposit", record: sipaDeposit })
        setSelectedTx(
          enrichTxDetailWithContact(dto, sipaDeposit.walletAddress, contactsDirectoryForTx),
        )
        return
      }

      const withdrawal = withdrawals.find(
        (r) => (r.l2TxHash ?? r.localId).toLowerCase() === id.toLowerCase(),
      )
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
    [
      sipaDeposits,
      withdrawals,
      mergedTransactions,
      contactsDirectoryForTx,
      paymentRequests.findById,
      transactions,
    ],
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
      logger.warn("[Activity] open explorer failed:", err)
    })
  }, [])

  // Copy/share the `https://paylink.zk.money/claim#…` universal link.
  const handlePaylinkCopy = useCallback(async () => {
    const url = liveSelectedTx?.paylink?.claimURL
    if (!url) return
    await setSecureClipboardString(url)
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

  const showTxDetail = selectedTx !== null

  return (
    <View style={{ flex: 1 }}>
      <NativeActivityView
        style={StyleSheet.absoluteFill}
        transactions={nativeTransactions}
        activeFilter={activeFilter}
        showsBackButton={false}
        isRefreshing={pullInFlight}
        isSyncing={syncing}
        onBack={handleBack}
        onFilterChange={handleFilterChange}
        onTransactionTap={handleTransactionTap}
        onTransactionAction={onTransactionAction}
        onRefresh={handleRefresh}
      />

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
