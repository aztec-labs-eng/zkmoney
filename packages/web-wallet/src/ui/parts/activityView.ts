import { formatUnits } from "viem"
import { DEFAULT_DECIMALS, PaylinkActionEnum } from "@obsidion/core/constants"
import type { StatusLabel } from "@obsidion/web-ds"
import {
  depositFunder,
  depositAmounts,
  failureReason,
  FUNDING_STATUS,
  isNativeEth,
  isZeroAddress,
  neverCreditsL2,
  shownSipaPhase,
  upgradeRunStep,
  validateAddress,
  type ContactRow,
  type CreatorLinkAction,
  type FeedItem,
  type Money,
  type PaylinkStatusKind,
  type PaylinkRecord,
  type PaymentRequest,
  type SipaDeposit,
  type TokenTransaction,
  type TransactionStatus,
  type UpgradeRun,
} from "@obsidion/front-core"
import { truncateMiddle } from "@obsidion/wallet-features/truncateMiddle"
import type { ArrivingNet } from "@obsidion/wallet-features/flows/deposit/arrivingNet"
import { DEPOSIT_PHASE_COPY } from "@obsidion/wallet-features/depositPhase"
import { upgradeStepLabel } from "@obsidion/wallet-features/migration/upgradeStep"
import { PAYLINK_ROW_STATUS, PAYLINK_ROW_TITLE } from "@obsidion/wallet-features/paylink/paylinkRow"
import { fmt } from "../../lib/fmt"
import copy from "./ActivityRow.copy"
import { rowTimestamp, tokenAmount, usdFigure } from "./format"
import { assetFigure } from "@obsidion/wallet-features/format"
import { usdCents } from "@obsidion/wallet-features/money"
import { contactDisplayName } from "@obsidion/wallet-features/contacts/contactsView"

export const DETECTING_AMOUNT = copy.amount.detecting

export interface ActivityRowView {
  id: string
  counterparty: string
  contact?: ContactRow
  counterpartyTag?: string
  avatarIcon?: string
  timestamp: string
  timestampMs: number
  amount: string
  statusLabel?: StatusLabel
  status: TransactionStatus
  error?: string
  txHash?: string
  networkId?: string
  note?: string
  paylink?: string
  paylinkStatus?: PaylinkStatusKind
  refundTxHash?: string
  refundStatus?: TransactionStatus
  canShare?: boolean
  creatorAction?: CreatorLinkAction
  paylinkRow?: PaylinkRecord
}

export function linkFragmentOf(paylink: string): string | null {
  const i = paylink.indexOf("#")
  return i >= 0 && i < paylink.length - 1 ? paylink.slice(i + 1) : null
}

export function depositAttribution(
  record: SipaDeposit,
  readsFills: boolean,
): {
  funder?: string
  fundingTxHash?: string
} {
  return {
    funder: depositFunder(record, readsFills),
    fundingTxHash: record.fundingTxHash ?? (record.direct ? record.sweepTxHash : undefined),
  }
}

export function depositHeadline(
  record: SipaDeposit,
  readsFills: boolean,
): { title?: string; address?: string } {
  return {
    title: record.walletName?.trim() || undefined,
    address: depositAttribution(record, readsFills).funder,
  }
}

export function depositGrossFigure(
  record: SipaDeposit,
  precision: "full" | "row" = "full",
  decimals?: number,
  unit?: string,
): string {
  const { grossAtomic, grossDisplay } = depositAmounts(record, decimals)
  if (unit)
    return precision === "row"
      ? assetFigure(grossAtomic, decimals ?? DEFAULT_DECIMALS, unit)
      : `${grossDisplay} ${unit}`
  if (!isNativeEth(record.tokenAddress)) return usdFigure(grossDisplay)
  return `${precision === "row" ? tokenAmount(grossDisplay) : grossDisplay} ETH`
}

export function depositRowAmount(
  record: SipaDeposit,
  exitable: boolean,
  decimals?: number,
  unit?: string,
  net?: ArrivingNet,
): string {
  const amounts = depositAmounts(record, decimals)
  const gross = depositGrossFigure(record, "row", decimals, unit)
  if (neverCreditsL2(record.phase)) return gross
  const credit = (atomic: bigint) =>
    unit
      ? `+${assetFigure(atomic, decimals ?? DEFAULT_DECIMALS, unit)}`
      : `+${usdFigure(formatUnits(atomic, decimals ?? DEFAULT_DECIMALS))}`
  if ((amounts.feeKnown || record.netAmount != null) && amounts.netAtomic > 0n)
    return credit(amounts.netAtomic)
  if (typeof net === "bigint" && !exitable && amounts.grossAtomic > 0n) return credit(net)
  return exitable || amounts.grossAtomic > 0n ? gross : DETECTING_AMOUNT
}

export function depositRowStatusLabel(
  record: SipaDeposit,
  net?: ArrivingNet,
): StatusLabel | undefined {
  if (depositOnItsWay(record)) return arrivingRowLabel(net)
  return DEPOSIT_PHASE_COPY[shownSipaPhase(record)].pill as StatusLabel | undefined
}

export function arrivingRowLabel(net: ArrivingNet | undefined): StatusLabel {
  return net === "unknown" ? copy.status.inProgress : copy.status.arriving
}

export function depositOnItsWay(record: SipaDeposit): boolean {
  return ON_ITS_WAY.has(shownSipaPhase(record))
}

const ON_ITS_WAY: ReadonlySet<ReturnType<typeof shownSipaPhase>> = new Set([
  "funding",
  "funded",
  "broadcast",
  "sweeping",
])

export function upgradeRowStatusLabel(run: UpgradeRun): StatusLabel | undefined {
  const step = upgradeRunStep(run)
  return step && (upgradeStepLabel(step) as StatusLabel)
}

export function txNoteFor(row: ActivityRowView, requests: PaymentRequest[]): string | undefined {
  if (row.note) return row.note
  const hash = row.txHash?.toLowerCase()
  if (!hash) return undefined
  return requests.find((r) => r.fulfillmentTxHash?.toLowerCase() === hash)?.note || undefined
}

type TxItem = Extract<FeedItem, { kind: "tx" }>

function sendLabel(tx: TokenTransaction, contact: ContactRow | undefined): string {
  if (contact) return contactDisplayName(contact)
  if (tx.toTag) return fmt(copy.counterparty.tag, { tag: tx.toTag })
  if (!tx.to) return copy.counterparty.unknown
  return validateAddress(tx.to) ? truncateMiddle(tx.to, 15) : tx.to
}

function receiveLabel(from: string | undefined, contact: ContactRow | undefined): string {
  if (contact) return contactDisplayName(contact)
  if (isZeroAddress(from)) return copy.counterparty.faucet
  if (!from || validateAddress(from)) return copy.counterparty.unknownSender
  return from
}

type LinkItem = Extract<FeedItem, { kind: "link" }>

export function linkRowView(item: LinkItem, now: number): ActivityRowView {
  const { link, view, op } = item
  const status = FUNDING_STATUS[item.funding]
  const failure = op?.cause === "interrupted" ? { code: "tx.interrupted" as const } : undefined
  return {
    id: item.id,
    counterparty: PAYLINK_ROW_TITLE[view.kind],
    avatarIcon: "link",
    timestamp: rowTimestamp(link.timestamp, now),
    timestampMs: link.timestamp,
    amount: `-${usdCents(item.amount)}`,
    statusLabel: view.state && PAYLINK_ROW_STATUS[view.state],
    status,
    error: failureReason({ status, action: PaylinkActionEnum.PAY, failure }),
    txHash: link.txHash || undefined,
    networkId: link.networkId,
    note: link.memo || undefined,
    paylink: link.paylink,
    paylinkStatus: item.paylinkStatus,
    refundTxHash: link.refundTxHash,
    refundStatus: item.refundStatus,
    canShare: view.canShare,
    creatorAction: item.creatorAction,
    paylinkRow: link,
  }
}

export type RowItem = TxItem | LinkItem

export const rowView = (item: RowItem, now: number): ActivityRowView =>
  item.kind === "link" ? linkRowView(item, now) : txRowView(item, now)

export function txRowView(item: TxItem, now: number): ActivityRowView {
  const { tx, link } = item
  const counterparty = link
    ? PAYLINK_ROW_TITLE[link.kind]
    : tx.action === "faucet"
    ? copy.counterparty.faucetDrip
    : tx.action === "send"
    ? sendLabel(tx as TokenTransaction, item.contact)
    : receiveLabel((tx as TokenTransaction).from, item.contact)
  const statusLabel: StatusLabel | undefined = link
    ? link.state && PAYLINK_ROW_STATUS[link.state]
    : tx.status === "pending"
    ? copy.status.pending
    : tx.status === "failed"
    ? copy.status.failed
    : undefined
  const memo = (tx as TokenTransaction).memo
  return {
    id: item.id,
    counterparty,
    contact: item.contact,
    counterpartyTag: item.counterpartyTag,
    avatarIcon: link ? "link" : tx.status === "pending" ? "clock" : undefined,
    timestamp: rowTimestamp(tx.timestamp, now),
    timestampMs: tx.timestamp,
    amount: `${item.direction === "out" ? "-" : "+"}${usdCents(item.amount)}`,
    statusLabel,
    status: tx.status,
    error: failureReason(tx),
    txHash: tx.txHash || undefined,
    networkId: tx.networkId,
    note: memo || undefined,
    canShare: link?.canShare,
  }
}

export function requestAmountText(
  money: Money,
  sign: "+" | "-" | "",
  anyWhenZero: boolean,
): string {
  return anyWhenZero && money.atomic === 0n ? copy.amount.any : `${sign}${usdCents(money)}`
}
