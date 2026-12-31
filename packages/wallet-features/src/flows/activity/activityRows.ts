/**
 * What the mobile app's detail sheets, and both fronts' activity rows (`entryWords.ts`), say about a
 * feed item. The web wallet's own sheets follow the same rules in `ui/parts/activityView.ts`.
 */
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS, PaylinkActionEnum } from "@obsidion/core/constants"
import {
  depositAmounts,
  failureReason,
  FUNDING_STATUS,
  isNativeEth,
  isZeroAddress,
  neverCreditsL2,
  shownSipaPhase,
  tokenAmount,
  upgradeRunStep,
  validateAddress,
  type ContactRow,
  type CreatorLinkAction,
  type FeedItem,
  type PaylinkRecord,
  type PaylinkStatusKind,
  type SipaDeposit,
  type TokenTransaction,
  type TransactionStatus,
  type UpgradeRun,
} from "@obsidion/front-core/headless"
import copy from "../../activityRow.copy"
import { contactDisplayName } from "../../contacts/contactsView"
import { DEPOSIT_PHASE_COPY } from "../../depositPhase"
import { upgradeStepLabel } from "../../migration/upgradeStep"
import { PAYLINK_ROW_STATUS, PAYLINK_ROW_TITLE } from "../../paylink/paylinkRow"
import { fmt } from "../../fmt"
import { truncateMiddle } from "../../truncateMiddle"
import { assetFigure, usdFigure } from "../../format"
import { usdCents } from "../../money"
import { requestAmountText } from "../../requestAmount"
import { bridgeInNet, depositNet, type ArrivingNet } from "../deposit/arrivingNet"

export const DETECTING_AMOUNT = copy.amount.detecting

export interface ActivityRow {
  id: string
  /** Saved-contact name when the counterparty resolves; fallback label otherwise. */
  counterparty: string
  /** Attached when the counterparty resolves — drives the gradient-initial avatar. */
  contact?: ContactRow
  /** The counterparty's @tag when the row knows it, saved or not: its conversation opens by it. */
  counterpartyTag?: string
  /** Chain-link glyph for paylink rows. */
  avatarIcon?: string
  /** Epoch ms — sort key for interleaving with the bridge feed. */
  timestampMs: number
  /** Signed fiat, e.g. "+$25.00" / "-$25.00". */
  amount: string
  /** "Pending" / "Failed", or a settled creator paylink row's link status (`linkRow`). */
  statusLabel?: string
  /**
   * The transaction's own state. Carried so the detail modal can re-derive the badge off a
   * refreshed link status instead of parsing the row's wording.
   */
  status: TransactionStatus
  /** What the detail sheet says about a failed row, in words (`failureReason`); never a raw throw. */
  error?: string
  /** On-chain hash — drives the detail modal's explorer link. Unset for pre-submit synth rows. */
  txHash?: string
  /** The rollup the row was made on; picks the explorer its hashes link to. */
  networkId?: string
  /** Sender-attached memo, when the stored row carries one. */
  note?: string
  /** Stored claim URL — creator paylink rows only; drives the detail modal's share section. */
  paylink?: string
  /** Row-derived claim-lifecycle state for creator paylink rows (the status pill). */
  paylinkStatus?: PaylinkStatusKind
  /** The refund that returned this link's escrow, on a refunded creator row. */
  refundTxHash?: string
  /** The state of the refund behind `refundTxHash`, as its own stored row has it. */
  refundStatus?: TransactionStatus
  /** The creator's link can still be handed out: Share / Copy. */
  canShare?: boolean
  /**
   * The recovery this creator paylink row offers, off its own stored flags and the clock — the row
   * reads no chain. Present means the escrow is the user's to take back, and the row carries the
   * button for it; the detail sheet re-derives the same verdict against a live status.
   */
  creatorAction?: CreatorLinkAction
  /**
   * The link behind a creator paylink row. The detail modal's reclaim/cancel gate reads fields no
   * view row carries (flavor, claim window, creator, refund material).
   */
  paylinkRow?: PaylinkRecord
}

/**
 * A deposit's gross: ETH sent by mistake in ETH, an investing asset in its `unit`, the stables in
 * dollars. The detail sheet shows every digit of a coin; a row trims them, or a long figure
 * squeezes out the row's label.
 */
export function depositGrossFigure(
  record: SipaDeposit,
  precision: "full" | "row" = "full",
  /** The row token's, which the record's amounts are in. */
  decimals: number = DEFAULT_DECIMALS,
  /** The symbol the row token counts in, when it is an investing asset's. */
  unit?: string,
): string {
  const { grossAtomic, grossDisplay } = depositAmounts(record, decimals)
  if (unit)
    return precision === "row"
      ? assetFigure(grossAtomic, decimals, unit)
      : `${grossDisplay} ${unit}`
  if (!isNativeEth(record.tokenAddress)) return usdFigure(grossDisplay)
  return `${precision === "row" ? tokenAmount(grossDisplay) : grossDisplay} ETH`
}

/**
 * The figure a deposit shows in the feed. The leading "+" is what renders an amount as a credit, so
 * only a deposit whose net is on its way into the L2 balance carries one — the rest show the whole
 * sum that sits at (or left) the deposit address, unsigned. `exitable` records show that gross for
 * want of a net.
 */
export function depositRowAmount(
  record: SipaDeposit,
  exitable: boolean,
  /** The row token's, which the record's amounts are in. */
  decimals: number = DEFAULT_DECIMALS,
  /** The symbol the row token counts in, when it is an investing asset's. */
  unit?: string,
  /**
   * What a deposit on its way credits where the record stores no fee: the net off the fee its
   * bridge-in quoted, or `unknown`, when the row shows its gross.
   */
  net?: ArrivingNet,
): string {
  const amounts = depositAmounts(record, decimals)
  const gross = depositGrossFigure(record, "row", decimals, unit)
  if (neverCreditsL2(record.phase)) return gross
  const credit = (atomic: bigint) =>
    `+${unit ? assetFigure(atomic, decimals, unit) : usdFigure(formatUnits(atomic, decimals))}`
  // An exact net needs a stored fee or a stored net; crediting a record with neither hands the user the fee.
  if ((amounts.feeKnown || record.netAmount != null) && amounts.netAtomic > 0n)
    return credit(amounts.netAtomic)
  if (typeof net === "bigint" && !exitable && amounts.grossAtomic > 0n) return credit(net)
  // A gross of zero on a phase still headed for L2 means the L1 amount is not read yet, never a real zero.
  return exitable || amounts.grossAtomic > 0n ? gross : DETECTING_AMOUNT
}

/**
 * The badge under a deposit row's amount, which its detail sheet reads too. On its way in it is
 * {@link arrivingRowLabel} of its `net`; else the phase's word from `DEPOSIT_PHASE_COPY`. A claimed
 * deposit carries no badge.
 */
export function depositRowStatusLabel(record: SipaDeposit, net?: ArrivingNet) {
  if (depositOnItsWay(record)) return arrivingRowLabel(net)
  return DEPOSIT_PHASE_COPY[shownSipaPhase(record)].pill
}

/**
 * The badge for a deposit on its way in, whose `net` its row shows: Arriving at its exact net, In
 * progress while no fee is stored and the row shows its gross.
 */
export function arrivingRowLabel(net: ArrivingNet | undefined) {
  return net === "unknown" ? copy.status.inProgress : copy.status.arriving
}

/** Whether `record` is between its funds leaving the sender and reaching Aztec. */
export function depositOnItsWay(record: SipaDeposit): boolean {
  return ON_ITS_WAY.has(shownSipaPhase(record))
}

const ON_ITS_WAY: ReadonlySet<ReturnType<typeof shownSipaPhase>> = new Set([
  "funding",
  "funded",
  "broadcast",
  "sweeping",
])

/** An upgrade's row status (`upgradeRunStep`), which the row draws a badge for. */
export function upgradeRowStatusLabel(run: UpgradeRun) {
  const step = upgradeRunStep(run)
  return step && upgradeStepLabel(step)
}

type DepositItem = Extract<FeedItem, { kind: "deposit" }>

/**
 * A deposit row's figure and badge. `decimals`: the row token's, which its amounts are in. `unit`:
 * the symbol it counts in, when it is an investing asset's.
 */
export function depositRow(item: DepositItem, decimals?: number, unit?: string) {
  const { arriving, record } = item
  if (arriving)
    return {
      amount:
        arriving.net !== undefined
          ? `+${usdFigure(formatUnits(arriving.net, DEFAULT_DECIMALS))}`
          : "",
      statusLabel: copy.status.pending,
    }
  // On its way, it credits its net: off its stored fee, else off the fee its bridge-in quoted.
  const net = !item.pending
    ? undefined
    : item.bridgeIn
    ? bridgeInNet(item.bridgeIn, record)
    : depositNet(record)
  return {
    amount: depositRowAmount(record, !!item.offer, decimals, unit, net),
    statusLabel: depositRowStatusLabel(record, net),
  }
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

/** A created link as its row and detail sheet show it. */
export function linkRow(item: LinkItem): ActivityRow {
  const { link, view, op } = item
  const status = FUNDING_STATUS[item.funding]
  const failure = op?.cause === "interrupted" ? { code: "tx.interrupted" as const } : undefined
  return {
    id: item.id,
    counterparty: PAYLINK_ROW_TITLE[view.kind],
    avatarIcon: "link",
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

/** A transfer or a created link: the items a transaction row shows. */
export type RowItem = TxItem | LinkItem

/** A row item as its row and detail sheet show it. */
export const activityRow = (item: RowItem): ActivityRow =>
  item.kind === "link" ? linkRow(item) : txRow(item)

/** A transaction item as its row and detail sheet show it. */
export function txRow(item: TxItem): ActivityRow {
  const { tx, link } = item
  const counterparty = link
    ? PAYLINK_ROW_TITLE[link.kind]
    : tx.action === "faucet"
    ? copy.counterparty.faucetDrip
    : tx.action === "send"
    ? sendLabel(tx as TokenTransaction, item.contact)
    : receiveLabel((tx as TokenTransaction).from, item.contact)
  const statusLabel = link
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
    avatarIcon: link ? "link" : tx.status === "pending" ? "clock-outline" : undefined,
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

type RequestItem = Extract<FeedItem, { kind: "request" | "paidLink" }>

/** A request's row: who it is with, its figure and where it stands. */
export function requestRow(item: RequestItem) {
  if (item.kind === "paidLink")
    return {
      counterparty: copy.counterparty.requestLink,
      amount: requestAmountText(item.amount, "+", true),
      statusLabel: copy.status.paid,
    }
  const { role, contact, request } = item
  const link = role === "outgoingLink"
  return {
    counterparty: link
      ? copy.counterparty.requestLink
      : contact
      ? contactDisplayName(contact)
      : fmt(copy.counterparty.tag, { tag: request.contactTag }),
    amount: requestAmountText(item.amount, role === "incoming" ? "-" : "+", link),
    statusLabel:
      role === "incoming"
        ? copy.status.youOwe
        : role === "outgoingContact"
        ? copy.status.owesYou
        : item.detected
        ? copy.status.paymentDetected
        : copy.status.unpaid,
  }
}
