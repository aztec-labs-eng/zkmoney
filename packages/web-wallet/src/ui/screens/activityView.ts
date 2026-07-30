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
  resolveContactByCounterparty,
  resolveContactForTx,
  validateAddress,
  type ContactRow,
  type FaucetTransaction,
  type PaylinkTransaction,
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
}

type ActivityDirectory = TxContactDirectory & {
  lookupByAddress: (address: string) => ContactRow | undefined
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

function truncateMiddle(str: string, maxLength = 15): string {
  if (str.length <= maxLength) return str
  const charsToShow = maxLength - 3
  return `${str.slice(0, Math.ceil(charsToShow / 2))}...${str.slice(-Math.floor(charsToShow / 2))}`
}

function formatFiat(amount: number, price: number, sign: "+" | "-"): string {
  return `${sign}$${Math.abs(amount * price).toFixed(2)}`
}

/** Projects TransactionStorage rows to enriched activity rows, newest first. */
export function buildActivityRows(
  transactions: Transaction[],
  directory: ActivityDirectory,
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
      const to = "to" in tx && typeof tx.to === "string" ? tx.to : undefined
      const from = "from" in tx && typeof tx.from === "string" ? tx.from : undefined
      const senderL2 =
        "senderL2Address" in tx && typeof tx.senderL2Address === "string"
          ? tx.senderL2Address
          : undefined

      let contact: ContactRow | undefined
      let counterparty: string
      if (isPaylink) {
        counterparty =
          tx.action === PaylinkActionEnum.PAY
            ? "Sent via link"
            : tx.action === PaylinkActionEnum.CLAIM
            ? "Received via link"
            : "Refunded via link"
      } else if (isFaucet) {
        counterparty = "Faucet drip"
      } else if (isSend) {
        contact = to ? resolveContactByCounterparty(to, directory) : undefined
        counterparty =
          contact?.name ?? (!to ? "Unknown" : validateAddress(to) ? truncateMiddle(to) : to)
      } else {
        contact =
          from || senderL2 ? resolveContactForTx(from ?? "", senderL2, directory) : undefined
        counterparty =
          contact?.name ??
          (isZeroAddress(from) ? "Faucet" : !from || validateAddress(from) ? "Private Money" : from)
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
      }
    })
}
