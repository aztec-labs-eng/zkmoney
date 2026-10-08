/**
 * Accounting export of the activity feed: one CSV row per settled movement of funds, oldest first.
 *
 * Every kind of stored record is mapped through an exhaustive table, so a new transaction action,
 * phase, intent or feed item kind fails the build until someone decides how it is reported.
 */
import { formatUnits } from "viem"
import { PaylinkActionEnum, WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import type { SIPADepositPhase, WithdrawalPhase } from "@obsidion/core/types"
import type { Transaction, TransactionStatus } from "../../../types/transactions"
import { requestLinkedSipaAddresses } from "../../paymentRequest/sipaRequestFulfillment"
import type { PaymentRequest } from "../../storages/RequestStorage"
import type { ActivityItem } from "../bridge/BridgeActivityFeed"
import type { WithdrawalRecord } from "../bridge/types"
import { withdrawalAmounts } from "../bridge/withdrawalAmounts"
import { depositAmounts } from "../deposits/depositAmounts"
import type { SIPADepositRecord } from "../deposits/SIPADepositStore"

export const ACTIVITY_CSV_COLUMNS = [
  "Date (UTC)",
  "Type",
  "Description",
  "Sent amount",
  "Sent currency",
  "Received amount",
  "Received currency",
  "Fee amount",
  "Fee currency",
  "Counterparty",
  "Note",
  "Aztec transaction hash",
  "Ethereum transaction hash",
] as const

export type ActivityCsvType =
  | "Payment sent"
  | "Payment received"
  | "Payment link created"
  | "Payment link claimed"
  | "Payment link refunded"
  | "Payment link paid to Ethereum"
  | "Payment request paid"
  | "Deposit"
  | "Withdrawal"
  | "Name registration"
  | "Migration out"
  | "Migration in"
  | "Savings deposit"
  | "Savings withdrawal"
  | "Test funds"

interface Money {
  amount: string
  currency: string
}

export interface ActivityCsvRow {
  timestampMs: number
  type: ActivityCsvType
  description: string
  sent?: Money
  received?: Money
  fee?: Money
  counterparty?: string
  note?: string
  aztecTxHash?: string
  ethereumTxHash?: string
}

export interface ActivityCsvSources {
  transactions: readonly Transaction[]
  items: readonly ActivityItem[]
  requests: readonly PaymentRequest[]
}

/** Only settled transactions moved funds; pending ones may still fail. */
const TRANSACTION_SETTLED: Record<TransactionStatus, boolean> = {
  success: true,
  pending: false,
  failed: false,
}

/** A withdrawal counts once funds left the escrow on Ethereum: paid out, or recovered after a failed swap. */
const WITHDRAWAL_SETTLED: Record<WithdrawalPhase, boolean> = {
  done: true,
  recovered: true,
  submitting: false,
  l2_mined: false,
  awaiting_proven: false,
  finalizing_l1: false,
  swapping: false,
  recoverable: false,
  failed: false,
}

/** A deposit counts once credited. A recovered one went back out on Ethereum and never reached the balance. */
const DEPOSIT_SETTLED: Record<SIPADepositPhase, boolean> = {
  claimed: true,
  resolved: false,
  funding: false,
  funded: false,
  broadcast: false,
  sweeping: false,
  pendingClaim: false,
  failed: false,
  recoverable: false,
  recovered: false,
}

type TxRow = (tx: Transaction) => ActivityCsvRow

/** null: the action moves no funds, or its movement is reported by another row. */
const TRANSACTION_ACTION: Record<Transaction["action"], TxRow | null> = {
  send: (tx) => ({
    ...txBase(tx),
    type: "Payment sent",
    description: "Sent to another zk.money account",
    sent: txMoney(tx),
    counterparty: counterpartyOf(
      "toTag" in tx && tx.toTag ? tx.toTag : "to" in tx ? tx.to : undefined,
    ),
  }),
  receive: (tx) => ({
    ...txBase(tx),
    type: "Payment received",
    description: "Received from another zk.money account",
    received: txMoney(tx),
    counterparty: counterpartyOf(
      "from" in tx && tx.from ? tx.from : "senderL2Address" in tx ? tx.senderL2Address : undefined,
    ),
  }),
  faucet: (tx) => ({
    ...txBase(tx),
    type: "Test funds",
    description: "Test funds from the faucet, with no value",
    received: txMoney(tx),
  }),
  [PaylinkActionEnum.PAY]: (tx) => ({
    ...txBase(tx),
    type: "Payment link created",
    description:
      "Funds moved into a payment link, held until someone claims it or you take them back",
    sent: txMoney(tx),
    counterparty: "to" in tx && tx.to?.includes("@") ? tx.to : undefined,
  }),
  [PaylinkActionEnum.CLAIM]: (tx) => ({
    ...txBase(tx),
    type: "Payment link claimed",
    description: "Claimed a payment link someone sent you",
    received: txMoney(tx),
  }),
  [PaylinkActionEnum.CLAIM_BACK]: (tx) => ({
    ...txBase(tx),
    type: "Payment link refunded",
    description: "Funds returned from a payment link you created",
    received: txMoney(tx),
  }),
  // Status words, not movements: the funds move on the CLAIM and CLAIM_BACK rows.
  [PaylinkActionEnum.REFUNDED]: null,
  [PaylinkActionEnum.CLAIMED]: null,
  contract_call: null,
  create_account: null,
  import_account: null,
}

type WithdrawalKind =
  | NonNullable<WithdrawalRecord["intent"]>
  | NonNullable<WithdrawalRecord["source"]>
  | `savings-${NonNullable<WithdrawalRecord["skyMove"]>["direction"]}`
  | "balance"

const WITHDRAWAL_KIND: Record<WithdrawalKind, { type: ActivityCsvType; description: string }> = {
  "balance": { type: "Withdrawal", description: "Withdrew to an Ethereum address" },
  "paylink": {
    type: "Payment link paid to Ethereum",
    description:
      "A payment link paid straight to an Ethereum address, without passing through the balance",
  },
  "registration": { type: "Name registration", description: "Paid for a zk.money name" },
  "migration": {
    type: "Migration out",
    description: "Own funds leaving the old network for the new one",
  },
  "savings-in": { type: "Savings deposit", description: "Own funds moved into savings" },
  "savings-out": { type: "Savings withdrawal", description: "Own funds moved out of savings" },
}

function withdrawalKind(record: WithdrawalRecord): WithdrawalKind {
  if (record.intent) return record.intent
  if (record.skyMove) return `savings-${record.skyMove.direction}`
  return record.source ?? "balance"
}

type DepositKind = NonNullable<SIPADepositRecord["intent"]> | "migration" | "request" | "deposit"

const DEPOSIT_KIND: Record<DepositKind, { type: ActivityCsvType; description: string }> = {
  deposit: { type: "Deposit", description: "Deposited from Ethereum" },
  request: { type: "Payment request paid", description: "A payment request paid from Ethereum" },
  registration: { type: "Deposit", description: "Deposit that also registered a zk.money name" },
  migration: {
    type: "Migration in",
    description: "Own funds arriving on the new network from the old one",
  },
}

type ItemRows = (item: ActivityItem, ctx: ItemContext) => ActivityCsvRow[]

interface ItemContext {
  migrationArrivals: ReadonlySet<string>
  requestAddresses: ReadonlySet<string>
}

/** Feed items by kind. Transfer kinds are reported from the stored transactions instead. */
const ITEM_KIND: Record<ActivityItem["kind"], ItemRows | null> = {
  "bridge.withdrawal": (item) =>
    item.kind === "bridge.withdrawal" && WITHDRAWAL_SETTLED[item.record.phase]
      ? [withdrawalRow(item.record)]
      : [],
  "bridge.sipaDeposit": (item, ctx) =>
    item.kind === "bridge.sipaDeposit" && DEPOSIT_SETTLED[item.record.phase]
      ? [depositRow(item.record, ctx)]
      : [],
  "p2p": null,
  "paylink": null,
  "request": null,
}

/** Every stored kind the export has a rule for; the tests pin each one. */
export const ACTIVITY_CSV_COVERAGE = {
  transactionActions: Object.keys(TRANSACTION_ACTION),
  transactionStatuses: Object.keys(TRANSACTION_SETTLED),
  withdrawalPhases: Object.keys(WITHDRAWAL_SETTLED),
  withdrawalKinds: Object.keys(WITHDRAWAL_KIND),
  depositPhases: Object.keys(DEPOSIT_SETTLED),
  depositKinds: Object.keys(DEPOSIT_KIND),
  itemKinds: Object.keys(ITEM_KIND),
}

export function buildActivityCsvRows(sources: ActivityCsvSources): ActivityCsvRow[] {
  const withdrawals = sources.items.flatMap((i) =>
    i.kind === "bridge.withdrawal" ? [i.record] : [],
  )
  const ctx: ItemContext = {
    migrationArrivals: new Set(
      withdrawals.filter((r) => r.intent === "migration").map((r) => r.recipient.toLowerCase()),
    ),
    requestAddresses: requestLinkedSipaAddresses(sources.requests),
  }
  const txRows = sources.transactions.flatMap((tx) => {
    const row = TRANSACTION_ACTION[tx.action]
    return row && TRANSACTION_SETTLED[tx.status] ? [row(tx)] : []
  })
  const itemRows = sources.items.flatMap((item) => ITEM_KIND[item.kind]?.(item, ctx) ?? [])
  return [...txRows, ...itemRows].sort((a, b) => a.timestampMs - b.timestampMs)
}

export function activityCsv(sources: ActivityCsvSources): string {
  const lines = [
    ACTIVITY_CSV_COLUMNS.map(cell),
    ...buildActivityCsvRows(sources).map((row) =>
      [
        new Date(row.timestampMs).toISOString().replace("T", " ").slice(0, 19),
        row.type,
        row.description,
        row.sent?.amount,
        row.sent?.currency,
        row.received?.amount,
        row.received?.currency,
        row.fee?.amount,
        row.fee?.currency,
        row.counterparty,
        row.note,
        row.aztecTxHash,
        row.ethereumTxHash,
      ].map(cell),
    ),
  ]
  return lines.map((line) => line.join(",")).join("\r\n") + "\r\n"
}

export function activityCsvFileName(now: Date = new Date()): string {
  return `zkmoney-activity-${now.toISOString().slice(0, 10)}.csv`
}

/** Quotes as RFC 4180 needs, and stops a spreadsheet reading text as a formula. */
function cell(value: string | undefined): string {
  if (!value) return ""
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

function txBase(tx: Transaction): Pick<ActivityCsvRow, "timestampMs" | "aztecTxHash" | "note"> {
  return {
    timestampMs: tx.timestamp,
    aztecTxHash: tx.txHash || undefined,
    note: "memo" in tx && tx.memo ? tx.memo : undefined,
  }
}

function txMoney(tx: Transaction): Money | undefined {
  if (!("token" in tx) || !tx.token) return undefined
  const atomic = "amountAtomic" in tx ? tx.amountAtomic : undefined
  return {
    amount: atomic
      ? formatUnits(BigInt(atomic), tx.token.decimals)
      : tx.token.amount.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 18 }),
    currency: tx.token.symbol || WALLET_TOKEN_SYMBOL,
  }
}

function counterpartyOf(who: string | undefined): string | undefined {
  if (!who) return undefined
  if (/^0x0+$/i.test(who)) return "Faucet"
  return who.startsWith("0x") ? `Aztec address ${who}` : `zk.money user @${who.replace(/^@/, "")}`
}

function positive(amount: bigint, display: string, currency: string): Money | undefined {
  return amount > 0n ? { amount: display, currency } : undefined
}

function withdrawalRow(record: WithdrawalRecord): ActivityCsvRow {
  const kind = WITHDRAWAL_KIND[withdrawalKind(record)]
  const amounts = withdrawalAmounts(record)
  const currency = record.tokenSymbol || WALLET_TOKEN_SYMBOL
  const outcome =
    record.phase === "recovered"
      ? `. The swap could not complete; the ${currency} was recovered to ${
          record.recoveryTarget ?? "your Ethereum address"
        }`
      : record.swapOutput
      ? `. Swapped to ${record.swapOutput} on arrival`
      : amounts.feeKnown
      ? `. ${amounts.netDisplay} ${currency} arrived after fees`
      : ""
  return {
    timestampMs: record.endTime ?? record.startTime,
    type: kind.type,
    description: kind.description + outcome,
    sent: { amount: amounts.grossDisplay, currency },
    fee: amounts.feeKnown ? positive(amounts.feeAtomic, amounts.feeDisplay, currency) : undefined,
    counterparty: `Ethereum address ${record.recipient}${
      record.recipientAlias ? ` (${record.recipientAlias})` : ""
    }`,
    aztecTxHash: record.l2TxHash,
    ethereumTxHash: record.swapExecuteTxHash ?? record.recoveryTxHash ?? record.l1TxHash,
  }
}

function depositRow(record: SIPADepositRecord, ctx: ItemContext): ActivityCsvRow {
  const address = record.sipaAddress.toLowerCase()
  const kind =
    DEPOSIT_KIND[
      record.intent ??
        (ctx.migrationArrivals.has(address)
          ? "migration"
          : ctx.requestAddresses.has(address)
          ? "request"
          : "deposit")
    ]
  const amounts = depositAmounts(record)
  const currency = record.tokenSymbol || WALLET_TOKEN_SYMBOL
  return {
    timestampMs: record.startTime,
    type: kind.type,
    description: kind.description,
    received: { amount: amounts.netDisplay, currency },
    fee: amounts.feeKnown ? positive(amounts.feeAtomic, amounts.feeDisplay, currency) : undefined,
    counterparty: record.fundingFromAddress
      ? `Ethereum address ${record.fundingFromAddress}`
      : undefined,
    aztecTxHash: record.claimTxHash,
    ethereumTxHash: record.fundingTxHash ?? record.sweepTxHash,
  }
}
