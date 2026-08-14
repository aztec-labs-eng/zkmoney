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
  type PaymentRequest,
  type SIPADepositRecord,
  type TokenTransaction,
  type Transaction,
  type TxContactDirectory,
} from "@obsidion/front-core"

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

/** Request-link SIPAs render as the request row, not a generic deposit. */
export function isRequestLinkedSipaDeposit(
  record: SIPADepositRecord,
  requests: ReadonlyArray<Pick<PaymentRequest, "sipaAddress">>,
): boolean {
  const addr = record.sipaAddress.toLowerCase()
  return requests.some((request) => request.sipaAddress?.toLowerCase() === addr)
}

const VISIBLE_ACTIONS = new Set<string>([
  "send",
  "receive",
  "faucet",
  PaylinkActionEnum.PAY,
  PaylinkActionEnum.CLAIM,
  PaylinkActionEnum.CLAIM_BACK,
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
  if (action === PaylinkActionEnum.PAY) return "Sent via link"
  if (action === PaylinkActionEnum.CLAIM) return "Received via link"
  return "Refunded via link"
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

/** Projects TransactionStorage rows to enriched activity rows, newest first. */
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
      const isPaylink =
        tx.action === PaylinkActionEnum.PAY ||
        tx.action === PaylinkActionEnum.CLAIM ||
        tx.action === PaylinkActionEnum.CLAIM_BACK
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

      const outgoing = isSend || tx.action === PaylinkActionEnum.PAY
      return {
        id: tx.txHash || tx.queueId || String(tx.timestamp),
        counterparty,
        contact,
        avatarIcon: isPaylink ? "link" : undefined,
        timestamp: `${formatDateLabel(tx.timestamp)}, ${formatTimeLabel(tx.timestamp)}`,
        timestampMs: tx.timestamp,
        // Receive rows don't always carry a price; the wallet's assets are USD-pegged, so 1:1.
        amount: outgoing
          ? formatFiat(tx.token?.amount ?? 0, tx.token?.price ?? 0, "-")
          : formatFiat(tx.token?.amount ?? 0, tx.token?.price || 1, "+"),
        statusLabel:
          tx.status === "pending" ? "Pending" : tx.status === "failed" ? "Failed" : undefined,
        txHash: tx.txHash || undefined,
        paylink,
        paylinkStatus: isPaylinkCreate
          ? paylinkStatusFor(tx as PaylinkTransaction, nowSec)
          : undefined,
      }
    })
}
