/**
 * Pure view logic for the activity list: transaction admission, counterparty→contact enrichment
 * (address-first, then bare-tag, then raw — front-core's shared resolver), and mobile-parity
 * fallback labels. Kept UI-free so vitest covers it.
 */
import { PaylinkActionEnum } from "@obsidion/core/constants"
import {
  formatDateLabel,
  formatTimeLabel,
  isZeroAddress,
  paylinkStatusFor,
  resolveContactByCounterparty,
  resolveContactForTx,
  truncateMiddle,
  validateAddress,
  type ContactRow,
  type FaucetTransaction,
  type PaylinkStatusKind,
  type PaylinkTransaction,
  type SIPADepositRecord,
  type TokenTransaction,
  type Transaction,
  type TxContactDirectory,
} from "@obsidion/front-core"

/** ULT-673 card statuses. Failed rows render as cancelled; there is no separate error card. */
export type ActivityCardStatus = "processing" | "completed" | "cancelled" | "active"
export type ActivityCardKind = "send" | "receive" | "paylinkSend" | "paylinkReceive"

export interface ActivityRowView {
  id: string
  kind: ActivityCardKind
  cardStatus: ActivityCardStatus
  /** Fixed per type: contact/counterparty name or the canonical paylink card title. */
  title: string
  /** In-progress verb, ".zk.money", "Cancelled", or the created-at line on active cards. */
  subLabel?: string
  /** Status chip on active cards ("Unclaimed" for an awaiting-claim creator paylink). */
  chip?: string
  /** Attached when the counterparty resolves — drives the gradient-initial avatar. */
  contact?: ContactRow
  timestamp: string
  /** Epoch ms — sort key for interleaving with the bridge feed. */
  timestampMs: number
  /** Signed fiat, e.g. "+$25.00" / "-$25.00". */
  amount: string
  statusLabel?: "Pending" | "Failed"
  /** On-chain hash — drives the detail modal's explorer link. Unset for pre-submit synth rows. */
  txHash?: string
  /** Stored claim URL — creator paylink rows only; drives the detail modal's share section. */
  paylink?: string
  /** Row-derived claim-lifecycle state for creator paylink rows (mobile's status pill). */
  paylinkStatus?: PaylinkStatusKind
}

/** Reconstruction fragment of a stored claim URL; null when the URL carries none. */
export function linkFragmentOf(paylink: string): string | null {
  const i = paylink.indexOf("#")
  return i >= 0 && i < paylink.length - 1 ? paylink.slice(i + 1) : null
}

/**
 * Fold a live chain check (`viewLink`: nullifier spent) into the row-derived status.
 * Refunded/migrated row flags win — a refund spends the same nullifier as a claim, so a spent
 * nullifier must not read as "Claimed" on those rows. A live "unclaimed" keeps the row's expired label.
 */
export function mergePaylinkLiveStatus(
  rowStatus: PaylinkStatusKind,
  live: "claimed" | "unclaimed",
): PaylinkStatusKind {
  if (rowStatus === "refunded" || rowStatus === "migrated") return rowStatus
  if (live === "claimed") return "claimed"
  return rowStatus === "expired" ? "expired" : "awaitingClaim"
}

/**
 * A deposit address that was derived and broadcast but never paid. Opening Add funds publishes one
 * whether or not the visitor goes on to send anything, and discovery records it at `amount: "0"` —
 * publishing an address is not an incoming payment, so it must not sit in the feed as "Pending".
 * Any evidence that funds arrived (a nonzero amount, a sweep, an advanced phase) shows the row.
 */
export function isUnfundedSipaDeposit(record: SIPADepositRecord): boolean {
  return (
    (record.phase === "broadcast" || record.phase === "resolved") &&
    Number(record.amount) === 0 &&
    !record.sweepTxHash &&
    !record.inboxIndex
  )
}

/** On-chain funder + funding tx for the deposit detail sheet. Prefers the Transfer sender. */
export function depositAttribution(record: SIPADepositRecord): {
  funder?: string
  fundingTxHash?: string
} {
  return {
    funder: record.fundingFromAddress ?? record.walletAddress,
    fundingTxHash: record.fundingTxHash,
  }
}

// CLAIM_BACK rows are hidden: a refund flips the creator's PAY row to cancelled,
// which is the one visible record of a cancelled paylink.
const VISIBLE_ACTIONS = new Set<string>([
  "send",
  "receive",
  "faucet",
  PaylinkActionEnum.PAY,
  PaylinkActionEnum.CLAIM,
])

function isVisibleActivityRow(
  tx: Transaction,
): tx is TokenTransaction | FaucetTransaction | PaylinkTransaction {
  if (!("token" in tx) || tx.token == null) return false
  return VISIBLE_ACTIONS.has(tx.action)
}

function formatFiat(amount: number, price: number, sign: "+" | "-"): string {
  return `${sign}$${Math.abs(amount * price).toFixed(2)}`
}

function sendLabel(to: string | undefined, contact: ContactRow | undefined): string {
  if (contact) return contact.name
  if (!to) return "Unknown"
  return validateAddress(to) ? truncateMiddle(to, 15) : to
}

function receiveLabel(from: string | undefined, contact: ContactRow | undefined): string {
  if (contact) return contact.name
  if (isZeroAddress(from)) return "Faucet"
  if (!from || validateAddress(from)) return "Private Money"
  return from
}

/** Whether the counterparty is a tag/contact (drives the completed ".zk.money" sub-label). */
function isTagCounterparty(raw: string | undefined, contact: ContactRow | undefined): boolean {
  if (contact) return true
  return !!raw && !isZeroAddress(raw) && !validateAddress(raw)
}

/** Projects TransactionStorage rows to Transaction Card view models, newest first. */
export function buildActivityRows(
  transactions: Transaction[],
  directory: TxContactDirectory,
  nowSec: number = Math.floor(Date.now() / 1000),
): ActivityRowView[] {
  return transactions
    .filter(isVisibleActivityRow)
    .sort((a, b) => b.timestamp - a.timestamp)
    .map((tx) => {
      const isSend = tx.action === "send"
      const isFaucet = tx.action === "faucet"
      const isPaylinkCreate = tx.action === PaylinkActionEnum.PAY
      const isPaylinkClaim = tx.action === PaylinkActionEnum.CLAIM
      const paylink =
        isPaylinkCreate && "paylink" in tx && typeof tx.paylink === "string"
          ? tx.paylink
          : undefined
      const to = "to" in tx && typeof tx.to === "string" ? tx.to : undefined
      const from = "from" in tx && typeof tx.from === "string" ? tx.from : undefined
      const senderL2 =
        "senderL2Address" in tx && typeof tx.senderL2Address === "string"
          ? tx.senderL2Address
          : undefined

      let contact: ContactRow | undefined
      let title: string
      let tagLike = false
      let kind: ActivityCardKind
      if (isPaylinkCreate) {
        kind = "paylinkSend"
        title = "Sent via paylink"
      } else if (isPaylinkClaim) {
        kind = "paylinkReceive"
        title = "Received via paylink"
      } else if (isFaucet) {
        kind = "receive"
        title = "Faucet drip"
      } else if (isSend) {
        kind = "send"
        contact = to ? resolveContactByCounterparty(to, directory) : undefined
        title = sendLabel(to, contact)
        tagLike = isTagCounterparty(to, contact)
      } else {
        kind = "receive"
        contact =
          from || senderL2 ? resolveContactForTx(from ?? "", senderL2, directory) : undefined
        title = receiveLabel(from, contact)
        tagLike = isTagCounterparty(from, contact)
      }

      const paylinkStatus = isPaylinkCreate
        ? paylinkStatusFor(tx as PaylinkTransaction, nowSec)
        : undefined

      // A refunded or expired creator paylink is a cancelled card; awaiting-claim is the
      // actionable active card. Failed rows are terminal and render as cancelled.
      let cardStatus: ActivityCardStatus
      if (tx.status === "pending") cardStatus = "processing"
      else if (tx.status === "failed") cardStatus = "cancelled"
      else if (paylinkStatus === "awaitingClaim") cardStatus = "active"
      else if (paylinkStatus === "refunded" || paylinkStatus === "expired") cardStatus = "cancelled"
      else cardStatus = "completed"

      const timestamp = `${formatDateLabel(tx.timestamp)}, ${formatTimeLabel(tx.timestamp)}`
      let subLabel: string | undefined
      if (cardStatus === "processing") {
        subLabel = isPaylinkCreate
          ? "Preparing..."
          : kind === "send"
          ? "Sending..."
          : "Receiving..."
      } else if (cardStatus === "cancelled") {
        subLabel = "Cancelled"
      } else if (cardStatus === "active") {
        subLabel = timestamp
      } else if (tagLike) {
        subLabel = ".zk.money"
      }

      const outgoing = isSend || isPaylinkCreate
      return {
        id: tx.txHash || tx.queueId || String(tx.timestamp),
        kind,
        cardStatus,
        title,
        subLabel,
        chip: cardStatus === "active" ? "Unclaimed" : undefined,
        contact,
        timestamp,
        timestampMs: tx.timestamp,
        // Receive rows don't always carry a price; the wallet's assets are USD-pegged, so 1:1.
        amount: outgoing
          ? formatFiat(tx.token?.amount ?? 0, tx.token?.price ?? 0, "-")
          : formatFiat(tx.token?.amount ?? 0, tx.token?.price || 1, "+"),
        statusLabel:
          tx.status === "pending" ? "Pending" : tx.status === "failed" ? "Failed" : undefined,
        txHash: tx.txHash || undefined,
        paylink,
        paylinkStatus,
      }
    })
}
