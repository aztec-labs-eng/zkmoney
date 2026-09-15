/**
 * Pure view logic for the activity list: transaction admission, counterparty→contact enrichment
 * (address-first, then bare-tag, then raw — front-core's shared resolver), and mobile-parity
 * fallback labels. Kept UI-free so vitest covers it.
 */
import { PaylinkActionEnum, QueueStatus } from "@obsidion/core/constants"
import type { StatusLabel } from "@obsidion/web-ds"
import {
  depositAmounts,
  formatDateLabel,
  formatTimeLabel,
  isSettledSipaPhase,
  isSubmittedUnconfirmed,
  isZeroAddress,
  PAYLINK_STATUS_LABEL,
  paylinkStatusFor,
  resolveContactByCounterparty,
  resolveContactForTx,
  truncateMiddle,
  validateAddress,
  type ContactRow,
  type FaucetTransaction,
  type PaylinkStatusKind,
  type PaylinkTransaction,
  type PaymentRequest,
  type SIPADepositPhase,
  type SIPADepositRecord,
  type TokenTransaction,
  type Transaction,
  type TransactionStatus,
  type TxContactDirectory,
  INTERRUPTED_SEND_ERROR,
} from "@obsidion/front-core"
import {
  creatorLinkAction,
  type CreatorLinkAction,
} from "../../features/paylink/creatorLinkActions"
import { usdFigure } from "../format"

export interface ActivityRowView {
  id: string
  /** Saved-contact name when the counterparty resolves; mobile-parity fallback label otherwise. */
  counterparty: string
  /** Attached when the counterparty resolves — drives the gradient-initial avatar. */
  contact?: ContactRow
  /** Chain-link glyph for paylink rows. */
  avatarIcon?: string
  timestamp: string
  /** Epoch ms — sort key for interleaving with the bridge feed. */
  timestampMs: number
  /** Signed fiat, e.g. "+$25.00" / "-$25.00". */
  amount: string
  /**
   * A pending or failed tx's state ("Pending", "Failed", "Cancelled", "Unconfirmed"), or a settled
   * creator paylink row's link status (`activityStatusLabel`).
   */
  statusLabel?: StatusLabel
  /**
   * The transaction's own state. Carried so the detail modal can re-derive the badge through
   * `activityStatusLabel` off a refreshed link status instead of parsing the row's wording.
   */
  status: TransactionStatus
  /** How a failed row ended, when it was not an ordinary failure. */
  failedAs?: FailedAs
  /**
   * What the detail sheet says about a failed row. Only the wallet's own messages are carried (an
   * interrupted send, a tx that may have been sent); other stored errors are raw throws.
   */
  error?: string
  /** On-chain hash — drives the detail modal's explorer link. Unset for pre-submit synth rows. */
  txHash?: string
  /** The operation that wrote the row; unlike its id and link, it survives a cancel. */
  operationId?: string
  /** Sender-attached memo, when the stored row carries one. */
  note?: string
  /** Stored claim URL — creator paylink rows only; drives the detail modal's share section. */
  paylink?: string
  /** Row-derived claim-lifecycle state for creator paylink rows (mobile's status pill). */
  paylinkStatus?: PaylinkStatusKind
  /** The refund that returned this link's escrow, on a refunded creator row. */
  refundTxHash?: string
  /**
   * The recovery this creator paylink row offers, off its own stored flags and the clock — the row
   * reads no chain. Present means the escrow is the user's to take back, and the row carries the
   * button for it; the detail sheet re-derives the same verdict against a live status.
   */
  creatorAction?: CreatorLinkAction
  /**
   * The stored row behind a creator paylink row. The detail modal's reclaim/cancel gate reads
   * fields no view row carries (flavor, claim window, creator, refund material).
   */
  paylinkRow?: PaylinkTransaction
}

/** A failed row cancelled before it was sent, or one whose tx may have been sent. */
export type FailedAs = "cancelled" | "unconfirmed"

function failedAs(tx: Transaction): FailedAs | undefined {
  if (tx.status !== "failed") return undefined
  if (tx.detailedStatus === QueueStatus.CANCELLED) return "cancelled"
  return isSubmittedUnconfirmed(tx) ? "unconfirmed" : undefined
}

const FAILED_LABEL: Record<FailedAs | "failed", StatusLabel> = {
  failed: "Failed",
  cancelled: "Cancelled",
  unconfirmed: "Unconfirmed",
}

/** Reconstruction fragment of a stored claim URL; null when the URL carries none. */
export function linkFragmentOf(paylink: string): string | null {
  const i = paylink.indexOf("#")
  return i >= 0 && i < paylink.length - 1 ? paylink.slice(i + 1) : null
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

/** Source-wallet name and funder address the deposit detail sheet puts over the facts. */
export function depositHeadline(record: SIPADepositRecord): { title: string; address?: string } {
  return {
    title: record.walletName?.trim() || "Wallet",
    address: depositAttribution(record).funder,
  }
}

/**
 * Phases whose funds will never reach the L2 balance: no sweep can move a `recoverable` deposit,
 * and a `recovered` one already went back out on L1. Their net is not a figure anyone is owed.
 */
export function neverCreditsL2(phase: SIPADepositPhase): boolean {
  return phase === "recoverable" || phase === "recovered"
}

/**
 * The figure a deposit shows in the feed and in its detail modal. The leading "+" is what renders
 * an amount as a credit, so only a deposit whose net is on its way into the L2 balance carries one —
 * the rest show the whole sum that sits at (or left) the deposit address, unsigned. `exitable`
 * records show that gross for want of a net.
 */
export function depositRowAmount(record: SIPADepositRecord, exitable: boolean): string {
  const amounts = depositAmounts(record)
  const gross = usdFigure(amounts.grossDisplay)
  if (neverCreditsL2(record.phase)) return gross
  if (amounts.netAtomic > 0n) return `+${usdFigure(amounts.netDisplay)}`
  // Net zero on a phase still headed for L2 means the L1 amount is not read yet, never a real zero.
  return exitable ? gross : "Detecting amount…"
}

/**
 * The badge under a deposit row's amount. A deposit no sweep can move leads, because what it asks
 * of the user outranks where it sits; anything still moving is simply pending; the settled phases
 * that never credited say which one they are, and a claimed deposit carries no badge at all.
 *
 * Keyed on the phase alone, in the words `depositStatus` uses for the same phases, so the row and
 * the detail sheet cannot read differently — including on a record whose recovery this device has no
 * key for, which still needs one.
 */
export function depositRowStatusLabel(
  record: Pick<SIPADepositRecord, "phase">,
): StatusLabel | undefined {
  if (record.phase === "recoverable") return "Needs recovery"
  if (!isSettledSipaPhase(record.phase)) return "Pending"
  if (record.phase === "recovered") return "Recovered"
  if (record.phase === "failed") return "Cancelled"
  return undefined
}

/**
 * A discovered SIPA deposit projected onto its intent — the display shadow of the SIPA's on-chain
 * implementation (DepositSIPA vs RegistrationSIPA). A note-discovered deposit is a plain
 * DepositIntent; one that registered a name is a RegistrationIntent that keeps the `@name` identity.
 * The feed renders both from the same deposit record, so the intent only sets the row's identity and
 * badge. The name is injected (the registering wallet tracks it locally, off-note) via
 * `registrationTagForSipa`.
 */
export type SipaDepositIntentRow =
  | { intent: "deposit"; record: SIPADepositRecord }
  | { intent: "registration"; name: string; record: SIPADepositRecord }

export function sipaDepositIntentRow(
  record: SIPADepositRecord,
  registrationName: string | undefined,
): SipaDepositIntentRow {
  return registrationName
    ? { intent: "registration", name: registrationName, record }
    : { intent: "deposit", record }
}

/**
 * The badge under a row's amount. An in-flight or failed transaction says so first — nothing about a
 * link's lifecycle is settled while the transaction that created it isn't. Past that, a creator
 * paylink row reads out where its link stands, in the same words the detail modal uses.
 *
 * That standing comes from stored flags and the clock alone (`paylinkStatusFor`): the feed reads no
 * chain, so "Expired" is `untilClaimable` against now, and "Claimed" means this device saw the claim.
 */
export function activityStatusLabel(
  status: TransactionStatus,
  paylinkStatus: PaylinkStatusKind | undefined,
  failedAs?: FailedAs,
): StatusLabel | undefined {
  if (status === "pending") return "Pending"
  if (status === "failed") return FAILED_LABEL[failedAs ?? "failed"]
  return paylinkStatus && PAYLINK_STATUS_LABEL[paylinkStatus]
}

// A refund is not a movement of its own: the escrow left and came back, so the creator's PAY row —
// reading "Refunded", carrying both hashes — is the whole round trip in one row.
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

function paylinkLabel(action: string): string {
  return action === PaylinkActionEnum.PAY ? "Sent via paylink" : "Received via paylink"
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

/**
 * The current row for an open tx detail. A row's id moves from queue id to tx hash as it lands, and
 * a cancel clears its queue id and link, so it is matched by id, link secret or operation id. A
 * pending detail whose row is gone closes ("close"); a settled one keeps its snapshot.
 */
export function liveDetailRow(
  open: ActivityRowView,
  rows: readonly ActivityRowView[],
): ActivityRowView | "close" {
  const secret = open.paylinkRow?.payToEmailSecret
  const match = rows.find(
    (r) =>
      r.id === open.id ||
      (!!secret && r.paylinkRow?.payToEmailSecret === secret) ||
      (!!open.operationId && r.operationId === open.operationId),
  )
  return match ?? (open.status === "pending" ? "close" : open)
}

/** The note a transaction's detail shows: the transfer's own memo, else the note of the request it paid. */
export function txNoteFor(row: ActivityRowView, requests: PaymentRequest[]): string | undefined {
  if (row.note) return row.note
  const hash = row.txHash?.toLowerCase()
  if (!hash) return undefined
  return requests.find((r) => r.fulfillmentTxHash?.toLowerCase() === hash)?.note || undefined
}

/**
 * Projects TransactionStorage rows to enriched activity rows, newest first. `nowSec` is chain
 * time; while it is unknown no creator recovery is offered (the contract gates on block time, not
 * the wall clock).
 */
export function buildActivityRows(
  transactions: Transaction[],
  directory: TxContactDirectory,
  nowSec?: number,
): ActivityRowView[] {
  return transactions
    .filter(isVisibleActivityRow)
    .sort((a, b) => b.timestamp - a.timestamp)
    .map((tx) => {
      const isSend = tx.action === "send"
      const isFaucet = tx.action === "faucet"
      const isPaylink = tx.action === PaylinkActionEnum.PAY || tx.action === PaylinkActionEnum.CLAIM
      const isPaylinkCreate = tx.action === PaylinkActionEnum.PAY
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
      let counterparty: string
      if (isPaylink) {
        counterparty = paylinkLabel(tx.action)
      } else if (isFaucet) {
        counterparty = "Faucet drip"
      } else if (isSend) {
        contact = to ? resolveContactByCounterparty(to, directory) : undefined
        counterparty = sendLabel(to, contact)
      } else {
        contact =
          from || senderL2 ? resolveContactForTx(from ?? "", senderL2, directory) : undefined
        counterparty = receiveLabel(from, contact)
      }

      const paylinkStatus = isPaylinkCreate
        ? paylinkStatusFor(tx as PaylinkTransaction, nowSec ?? Math.floor(Date.now() / 1000))
        : undefined
      // The swipe action opens the refund sheet straight from the row, with no live check, so a
      // create whose escrow is not on chain yet must not offer it. The row is still spinning and
      // tapping it reaches the detail sheet, which explains why.
      const creatorAction =
        paylinkStatus && nowSec != null && tx.status === "success"
          ? creatorLinkAction(tx as PaylinkTransaction, { nowSec, liveStatus: paylinkStatus })
          : null
      const outgoing = isSend || tx.action === PaylinkActionEnum.PAY
      const ended = failedAs(tx)
      return {
        id: tx.txHash || tx.queueId || String(tx.timestamp),
        counterparty,
        contact,
        avatarIcon: isPaylink ? "link" : tx.status === "pending" ? "clock-outline" : undefined,
        // A tx still waiting for the network says so where its time will go.
        timestamp:
          tx.status === "pending"
            ? outgoing
              ? "Sending…"
              : "Receiving…"
            : `${formatDateLabel(tx.timestamp)}, ${formatTimeLabel(tx.timestamp)}`,
        timestampMs: tx.timestamp,
        // Scanned rows carry no price; the wallet's assets are USD-pegged, so 1:1.
        amount: formatFiat(tx.token?.amount ?? 0, tx.token?.price || 1, outgoing ? "-" : "+"),
        statusLabel: activityStatusLabel(tx.status, paylinkStatus, ended),
        status: tx.status,
        failedAs: ended,
        error:
          tx.status === "failed" && (tx.error === INTERRUPTED_SEND_ERROR || ended === "unconfirmed")
            ? tx.error
            : undefined,
        txHash: tx.txHash || undefined,
        operationId: tx.operationId,
        note: "memo" in tx && typeof tx.memo === "string" && tx.memo ? tx.memo : undefined,
        paylink,
        paylinkStatus,
        refundTxHash:
          isPaylinkCreate && "refundTxHash" in tx && typeof tx.refundTxHash === "string"
            ? tx.refundTxHash
            : undefined,
        creatorAction: creatorAction ?? undefined,
        paylinkRow: isPaylinkCreate ? (tx as PaylinkTransaction) : undefined,
      }
    })
}
