import { DEFAULT_DECIMALS, PaylinkActionEnum } from "@obsidion/core/constants"
import { hiddenBehindOwnWithdrawal, itemStartTime, type ActivityItem } from "./feedRules"
import type { WithdrawalRecord } from "../../core/services/bridge/types"
import type { BridgeInPays, BridgeInRecord } from "../../core/services/crossChain/types"
import type { BackupRotationRecord } from "../backup/backupRotations"
import { bridgeInDelivers, bridgeInPaying } from "../deposits/bridgeIns"
import { WITHDRAWAL_TERMINAL_PHASES } from "../../core/services/bridge/types"
import {
  isFundsLegUnsent,
  isWithdrawalGroupTerminal,
  withdrawalGroupsOf,
  withdrawalGroupTime,
  type WithdrawalGroup,
} from "../../core/services/bridge/withdrawalGroups"
import { isWithdrawalDelayed } from "../../core/services/bridge/withdrawalPhases"
import type {
  ActivityCsvSources,
  SavingsCsvSources,
} from "../../core/services/activity/activityCsv"
import { depositAmounts } from "../../core/services/deposits/depositAmounts"
import {
  sipaReasonShown,
  type SipaProcessingState,
} from "../../core/services/deposits/sipaProcessing"
import { sipaCredits } from "../../core/services/deposits/sipaCredits"
import {
  isAccountMoveSipa,
  isSettledSipaPhase,
  isUnfundedSipaDeposit,
  type SipaDeposit,
} from "../deposits/sipaDeposits"
import { upgradeRecipients, upgradeRunsOf, type UpgradeRun } from "../../core/migration/upgradeRuns"
import { chainUpgradeBatches } from "../../core/migration/chainUpgradeBatches"
import type { UpgradeBatchItem } from "../../core/migration/upgradeActivity"
import type { OldVersionWithdrawal } from "../../core/migration/OldVersionWithdrawalStorage"
import {
  creatorLinkAction,
  isOtherRollupLink,
  type CreatorLinkAction,
} from "../../core/services/paylink/creatorLinkAction"
import { paylinkRowView, type PaylinkRowView } from "../../core/services/paylink/paylinkRowView"
import { paylinkStatusFor, type PaylinkStatusKind } from "../../core/services/paylink/paylinkStatus"
import { assetUsd, holdingUsd } from "../../core/services/holdings/holdingFigures"
import type { HoldingPrice } from "../../core/services/holdings/holdingFigures"
import {
  resolveContactByCounterparty,
  resolveContactForTx,
  type TxContactDirectory,
} from "../../core/txContactResolution"
import type { ContactRow } from "../contacts/contacts"
import type {
  FaucetTransaction,
  PaylinkTransaction,
  TokenTransaction,
  Transaction,
  TransactionStatus,
} from "../../types/transactions"
import { FUNDING_STATUS, operationIndex, withOperation } from "../operations/operations"
import type { Funding, OperationIndex } from "../operations/operations"
import type { OperationRecord } from "../operations/operationTransition"
import type { PaylinkRecord } from "../paylinks/paylinkTransition"
import { fundingKeys, isLinkFunding } from "../paylinks/paylinks"
import { normalizeTag } from "../../utils/normalizeTag"
import { isZeroAddress, validateAddress } from "../../utils/validate"
import {
  backupAddRunning,
  backupAdded,
  backupFee,
  registrationCost,
  bridgeItemTime,
  depositExitOffer,
  depositRowPayment,
  fundingRecovery,
  isAddedBackupDeposit,
  isMoveFromPrevious,
  isWaitingAtPrevious,
  isStoppedBackupDeposit,
  migrationAmounts,
  neverCreditsL2,
  registrationFor,
  registrationTagForDeposit,
  registrationTagForSipa,
  withdrawalExit,
  withdrawalIntent,
  type BackupFee,
  type DepositOffer,
  type FundingRecovery,
  type Registrations,
  type WithdrawalExit,
} from "./feedRules"
import type { Loaded } from "../store/recordSource"
import type { RecordSet } from "../store/persistentStore"
import { derived, type ReadonlyStore } from "../store/store"
import { selectMoveState, type MoveState } from "../moves/moveState"
import { burnForMove, isMoveSettled, landsIn, type MoveRecord } from "../moves/moveTransition"
import { fulfillingReceive, type PaymentRequest } from "../messaging/requests"
import { rowKey } from "../transfers/transfers"

export interface Money {
  atomic: bigint
  decimals: number
}

export interface FeedSources {
  rows: RecordSet<Transaction>
  links: RecordSet<PaylinkRecord>
  operations: RecordSet<OperationRecord>
  cutoff?: number
  requests: readonly PaymentRequest[]
  requestsLoaded?: boolean
  deposits: RecordSet<SipaDeposit>
  withdrawals: Loaded<WithdrawalRecord>
  bridgeIns: Loaded<BridgeInRecord>
  upgrades: {
    items: readonly UpgradeBatchItem[]
    recipients: ReadonlySet<string>
    loaded: boolean
  }
  moves: RecordSet<MoveRecord>
  movesReplayed: boolean
  oldVersionWithdrawals: readonly OldVersionWithdrawal[]
  oldVersionWithdrawalsUnread?: boolean
  processing: ReadonlyMap<string, SipaProcessingState>
  rotations: readonly BackupRotationRecord[] | "unread"
  rotationsFailed?: boolean
  syncing: boolean
  now: number
}

export type FeedBase = Omit<FeedSources, "rows">

export function mergedRows<R extends { id: string } = Transaction>(
  sets: readonly ReadonlyStore<RecordSet<R>>[],
): ReadonlyStore<RecordSet<R>> {
  return derived(sets, (...read) => ({
    records: [...new Map(read.flatMap((set) => set.records.map((row) => [row.id, row]))).values()],
    loaded: read.every((set) => set.loaded),
    failed: read.some((set) => set.failed),
  }))
}

export interface FeedContext {
  contacts: { rows: readonly ContactRow[]; hydrated: boolean; failed: boolean }
  registrations: Registrations
  registration?: { sipaAddress: string; ts: number }
  chainNowSec?: number
  activeNetworkId?: string
  account?: string
  balanceReadAt?: BalanceReadAt
  holdingPrices?: ReadonlyMap<string, HoldingPrice>
  savingsTokens?: ReadonlyMap<string, string>
  investTokens?: ReadonlySet<string>
  savingsUnknown?: boolean
  oldVersions?: ArrivingFunds
  backupMove?: BackupMove
  previousAccount?: string
  activating?: boolean
}

interface Base {
  id: string
  ts: number
  direction: "in" | "out"
  pending: boolean
}

export type RequestRole = "incoming" | "outgoingContact" | "outgoingLink"

export type FeedItem = Base &
  (
    | {
        kind: "request"
        request: PaymentRequest
        role: RequestRole
        amount: Money
        detected: boolean
        contact?: ContactRow
      }
    | { kind: "paidLink"; request: PaymentRequest; amount: Money }
    | {
        kind: "tx"
        tx: TokenTransaction | FaucetTransaction | PaylinkTransaction
        amount: Money
        contact?: ContactRow
        counterpartyTag?: string
        link?: PaylinkRowView
      }
    | {
        kind: "link"
        link: PaylinkRecord
        funding: Funding
        op?: OperationRecord
        amount: Money
        view: PaylinkRowView
        paylinkStatus: PaylinkStatusKind
        refundStatus?: TransactionStatus
        creatorAction?: CreatorLinkAction
      }
    | { kind: "upgrade"; run: UpgradeRun }
    | {
        kind: "withdrawalGroup"
        group: WithdrawalGroup
        head: WithdrawalRecord
        delayed?: WithdrawalRecord
        exit?: { record: WithdrawalRecord; exit: WithdrawalExit }
        unsent: boolean
      }
    | MoveFields
    | {
        kind: "withdrawal"
        record: WithdrawalRecord
        intent: WithdrawalRecord["intent"]
        delayed: boolean
        exit?: WithdrawalExit
        registrationTag?: string
        recovery?: FundingRecovery
        added?: true
        fee?: BackupFee
        cost?: bigint
        running?: true
      }
    | {
        kind: "deposit"
        record: SipaDeposit
        payment?: string
        processing?: SipaProcessingState
        intent: "deposit" | "registration" | "migration" | "backup"
        stopped?: true
        added?: true
        tag?: string
        offer: DepositOffer | null
        subline?: { reason: SipaProcessingState["reason"]["kind"] } | "stuck"
        arriving?: { net?: bigint }
        bridgeIn?: BridgeInRecord
      }
    | { kind: "registration" }
    | { kind: "oldVersionWithdrawal"; record: OldVersionWithdrawal }
    | {
        kind: "bridgeIn"
        record: BridgeInRecord
        pays?: BridgeInPays
      }
  )

interface MoveFields {
  kind: "move"
  move: MoveRecord
  burn?: WithdrawalRecord
  state: MoveState
}

export type MoveItem = Base & MoveFields

export const findMoveItem = (
  items: readonly { kind: string }[],
  id: string,
): MoveItem | undefined =>
  items
    .filter((i): i is MoveItem => i.kind === "move")
    .find((i) => i.id === id || i.move.withdrawalLocalId === id)

export interface ArrivingFunds {
  main: bigint
  savings: bigint
}

export interface Arriving extends ArrivingFunds {
  vaultSwapping: ReadonlyMap<string, bigint>
  savingsInto: ReadonlyMap<string, bigint>
}

export interface BackupMove {
  main: bigint
  shares: ReadonlyMap<string, bigint>
}

export interface BalanceReadAt {
  main?: number
  holdings?: ReadonlyMap<string, number>
}

export interface Feed {
  items: FeedItem[]
  cancelled: FeedItem[]
  bridge: ActivityItem[]
  groups: WithdrawalGroup[]
  upgradeRuns: UpgradeRun[]
  hydrated: boolean
  requestsUnavailable: boolean
  oldVersionWithdrawalsUnread: boolean
  arriving: Arriving
  upgradesLoaded: boolean
  savings: { items: MoveItem[]; hydrated: boolean }
  csv: Omit<ActivityCsvSources, "walletToken" | "chainName" | "readsFills">
  savingsCsv: Omit<SavingsCsvSources, "walletToken">
}

const lower = (value: string) => value.toLowerCase()

export function requestMoney(
  request: Pick<PaymentRequest, "amountAtomic" | "tokenDecimals">,
): Money {
  return { atomic: BigInt(request.amountAtomic), decimals: request.tokenDecimals }
}

const isExpired = (request: PaymentRequest, now: number) =>
  request.expiresAt != null && now > request.expiresAt

export function approvedContactTags(contacts: readonly ContactRow[]): Set<string> {
  return new Set(
    contacts.flatMap((c) =>
      c.addressKind === "aztec-l2" && !c.autoAdded ? [c.tag.toLowerCase()] : [],
    ),
  )
}

export function isFromNonContact(
  request: Pick<PaymentRequest, "direction" | "contactTag">,
  contactTags: ReadonlySet<string>,
): boolean {
  return (
    request.direction === "incoming" && !contactTags.has(request.contactTag.trim().toLowerCase())
  )
}

export function nonContactInbox(
  requests: readonly PaymentRequest[],
  contacts: readonly ContactRow[],
  now: number,
): PaymentRequest[] {
  const tags = approvedContactTags(contacts)
  return requests
    .filter((r) => r.status === "pending" && !isExpired(r, now) && isFromNonContact(r, tags))
    .sort((a, b) => b.createdAt - a.createdAt)
}

export interface PaidLinkPayer {
  displayName: string
  contact?: ContactRow
}

export function payerForPaidLink(
  request: Pick<PaymentRequest, "id" | "fulfillmentTxHash">,
  rows: readonly Transaction[],
  contacts: readonly ContactRow[],
): PaidLinkPayer | undefined {
  const tx = fulfillingReceive(request, rows)
  if (!tx) return undefined
  const contact = resolveContactForTx(tx.from ?? "", tx.senderL2Address, directoryOf(contacts))
  if (contact) return { displayName: contact.name, contact }
  const from = tx.from
  if (!from || isZeroAddress(from) || validateAddress(from)) return undefined
  return { displayName: from.startsWith("@") ? from : `@${from}` }
}

export function payerAddedToContacts(contact: ContactRow | undefined): boolean {
  return !!contact && contact.addressKind === "aztec-l2" && !contact.autoAdded
}

const directoryOf = (contacts: readonly ContactRow[]): TxContactDirectory => ({
  contacts: [...contacts],
  lookup: (idOrTag) => contacts.find((c) => c.id === idOrTag || c.tag === idOrTag),
})

const isPaidLink = (r: PaymentRequest) =>
  r.direction === "outgoing" && r.kind === "link" && r.status === "fulfilled"

const VISIBLE_ACTIONS: ReadonlySet<string> = new Set([
  "send",
  "receive",
  "faucet",
  PaylinkActionEnum.PAY,
  PaylinkActionEnum.CLAIM,
])

type VisibleTx = TokenTransaction | FaucetTransaction | PaylinkTransaction

const isVisible = (tx: Transaction): tx is VisibleTx =>
  "token" in tx && tx.token != null && VISIBLE_ACTIONS.has(tx.action)

function statusOf(
  txHash: string | undefined,
  ops: OperationIndex,
  rows: ReadonlyMap<string, TransactionStatus>,
): TransactionStatus | undefined {
  if (!txHash) return undefined
  const { op, funding } = withOperation({ txHash }, ops)
  return op ? FUNDING_STATUS[funding] : rows.get(lower(txHash))
}

function linkItems(
  links: readonly PaylinkRecord[],
  ops: OperationIndex,
  statusByHash: ReadonlyMap<string, TransactionStatus>,
  sources: Pick<FeedSources, "now">,
  ctx: Pick<FeedContext, "chainNowSec" | "activeNetworkId" | "account">,
): FeedItem[] {
  const { chainNowSec } = ctx
  const clockSec = chainNowSec ?? Math.floor(sources.now / 1000)
  return links.map((link): FeedItem => {
    const { op, funding, refunding } = withOperation(link, ops)
    const status = FUNDING_STATUS[funding]
    const linkStatus = paylinkStatusFor(link, clockSec)
    const refundStatus = statusOf(link.refundTxHash, ops, statusByHash)
    const view = paylinkRowView(link, {
      status,
      create: true,
      linkStatus,
      offer:
        chainNowSec != null
          ? creatorLinkAction(link, status, {
              nowSec: chainNowSec,
              liveStatus: linkStatus,
              account: ctx.account,
            })
          : null,
      refundStatus,
      refundStarting: !!refunding,
      retired: isOtherRollupLink(link, ctx.activeNetworkId),
      nowSec: clockSec,
    })
    const paylinkStatus = view.refunded ? "refunded" : linkStatus
    return {
      kind: "link",
      id: link.txHash ? lower(link.txHash) : link.id,
      ts: link.timestamp,
      direction: "out",
      pending: status === "pending" || (status === "success" && paylinkStatus === "awaitingClaim"),
      link,
      funding,
      op,
      amount: { atomic: link.amountAtomic, decimals: link.token?.decimals ?? DEFAULT_DECIMALS },
      view,
      paylinkStatus,
      refundStatus,
      creatorAction: view.recovery ?? undefined,
    }
  })
}

function txItems(
  rows: readonly Transaction[],
  requests: readonly PaymentRequest[],
  directory: TxContactDirectory,
  funded: ReadonlySet<string>,
  nowSec: number,
  { previousAccount, account }: Pick<FeedContext, "previousAccount" | "account">,
): FeedItem[] {
  const paidByLink = new Set(
    requests.flatMap((r) =>
      isPaidLink(r) && r.fulfillmentTxHash ? [lower(r.fulfillmentTxHash)] : [],
    ),
  )
  return rows
    .filter(isVisible)
    .filter((tx) => !isLinkFunding(tx, funded))
    .filter((tx) => tx.action !== "receive" || !tx.txHash || !paidByLink.has(lower(tx.txHash)))
    .filter((tx) => !isMoveFromPrevious(tx, previousAccount, account))
    .sort((a, b) => b.timestamp - a.timestamp)
    .map((tx): FeedItem => {
      const create = tx.action === PaylinkActionEnum.PAY
      const view =
        create || tx.action === PaylinkActionEnum.CLAIM
          ? paylinkRowView(tx as PaylinkTransaction, { status: tx.status, create, nowSec })
          : undefined
      let contact: ContactRow | undefined
      let counterpartyTag: string | undefined
      if (!view && tx.action === "send") {
        const { to, toTag } = tx as TokenTransaction
        contact =
          (to ? resolveContactByCounterparty(to, directory) : undefined) ??
          (toTag ? directory.lookup(toTag) : undefined)
        counterpartyTag = toTag
      } else if (!view && tx.action !== "faucet") {
        const { from, senderL2Address } = tx as TokenTransaction
        contact =
          from || senderL2Address
            ? resolveContactForTx(from ?? "", senderL2Address, directory)
            : undefined
        counterpartyTag =
          from && !validateAddress(from) ? normalizeTag(from) ?? undefined : undefined
      }
      return {
        kind: "tx",
        id: rowKey(tx),
        ts: tx.timestamp,
        direction: tx.action === "send" || create ? "out" : "in",
        pending: tx.status === "pending",
        tx,
        amount: { atomic: tx.amountAtomic, decimals: tx.token?.decimals ?? DEFAULT_DECIMALS },
        contact,
        counterpartyTag: contact?.addressKind === "aztec-l2" ? contact.tag : counterpartyTag,
        link: view,
      }
    })
}

type DepositView = Extract<ActivityItem, { kind: "bridge.sipaDeposit" }>

function paidLinkDeposit(
  { paidByDeposit: paid }: PaymentRequest,
  views: readonly DepositView[],
): DepositView | undefined {
  if (!paid) return undefined
  const address = lower(paid.sipaAddress)
  return views.find(
    (view) =>
      lower(view.record.sipaAddress) === address &&
      (paid.inboxIndex ? depositRowPayment(view) === paid.inboxIndex : !view.payment),
  )
}

function requestLinkedDeposits(
  requests: readonly PaymentRequest[],
  paidBy: (request: PaymentRequest) => DepositView | undefined,
): (view: DepositView) => boolean {
  const pending = new Set<string>()
  const paying = new Set<DepositView>()
  for (const request of requests) {
    if (!request.sipaAddress) continue
    if (request.status === "pending") pending.add(lower(request.sipaAddress))
    const paid = request.status === "fulfilled" && paidBy(request)
    if (paid) paying.add(paid)
  }
  return (view) => pending.has(lower(view.record.sipaAddress)) || paying.has(view)
}

function requestItems(
  requests: readonly PaymentRequest[],
  rows: readonly Transaction[],
  deposits: readonly SipaDeposit[],
  directory: TxContactDirectory,
  ctx: FeedContext,
  now: number,
  paidBy: (request: PaymentRequest) => DepositView | undefined,
): FeedItem[] {
  const contactsCurrent = ctx.contacts.hydrated && !ctx.contacts.failed
  const tags = approvedContactTags(ctx.contacts.rows)
  const bySipa = new Map(deposits.map((d) => [lower(d.sipaAddress), d]))
  const open = requests
    .filter(
      (r) =>
        r.status === "pending" &&
        !isExpired(r, now) &&
        !r.unlisted &&
        (contactsCurrent ? !isFromNonContact(r, tags) : r.direction !== "incoming"),
    )
    .map((request): FeedItem => {
      const role: RequestRole =
        request.direction === "incoming"
          ? "incoming"
          : request.kind === "link"
          ? "outgoingLink"
          : "outgoingContact"
      const deposit = request.sipaAddress ? bySipa.get(lower(request.sipaAddress)) : undefined
      const detected =
        role === "outgoingLink" &&
        !!deposit &&
        (depositAmounts(deposit).grossAtomic > 0n ||
          (deposit.phase !== "broadcast" && deposit.phase !== "resolved"))
      return {
        kind: "request",
        id: request.id,
        ts: request.createdAt,
        direction: role === "incoming" ? "out" : "in",
        pending: true,
        request,
        role,
        amount: requestMoney(request),
        detected,
        contact: request.contactTag ? directory.lookup(request.contactTag) : undefined,
      }
    })
  const paid = requests.filter(isPaidLink).map((request): FeedItem => {
    const deposit = paidBy(request)?.record
    const receive = fulfillingReceive(request, rows)
    const net = deposit ? depositAmounts(deposit).netAtomic : 0n
    const amount: Money = receive
      ? { atomic: receive.amountAtomic, decimals: receive.token.decimals }
      : net > 0n
      ? { atomic: net, decimals: DEFAULT_DECIMALS }
      : requestMoney(request)
    return {
      kind: "paidLink",
      id: request.id,
      ts: deposit ? deposit.endTime ?? deposit.startTime : receive?.timestamp ?? request.createdAt,
      direction: "in",
      pending: false,
      request,
      amount,
    }
  })
  return [...open, ...paid]
}

const CANCELLED_KEPT_MS = 35_000

function cancelledRequestItems(
  requests: readonly PaymentRequest[],
  directory: TxContactDirectory,
  now: number,
): FeedItem[] {
  return requests
    .filter(
      (r) =>
        r.status === "cancelled" &&
        r.direction === "outgoing" &&
        !r.split &&
        !r.unlisted &&
        r.cancelledAt !== undefined &&
        now - r.cancelledAt < CANCELLED_KEPT_MS,
    )
    .map(
      (request): FeedItem => ({
        kind: "request",
        id: request.id,
        ts: request.createdAt,
        direction: "in",
        pending: false,
        request,
        role: request.kind === "link" ? "outgoingLink" : "outgoingContact",
        amount: requestMoney(request),
        detected: false,
        contact: request.contactTag ? directory.lookup(request.contactTag) : undefined,
      }),
    )
    .sort((a, b) => b.ts - a.ts)
}

function bridgeOf(sources: FeedSources): ActivityItem[] {
  const withdrawals = sources.withdrawals.records
  const { upgrades } = sources
  const chainBatches = upgrades.loaded
    ? chainUpgradeBatches(sources.deposits.records, upgrades.recipients)
    : []
  const items: ActivityItem[] = [
    ...sources.deposits.records
      .filter((record) => !hiddenBehindOwnWithdrawal(record, withdrawals, sources.now))
      .flatMap((stored) =>
        sipaCredits(stored).map(({ record, payment }): ActivityItem => {
          if (payment) return { kind: "bridge.sipaDeposit", record, payment }
          const processing = sources.processing.get(lower(record.sipaAddress))
          return processing
            ? { kind: "bridge.sipaDeposit", record, processing }
            : { kind: "bridge.sipaDeposit", record }
        }),
      ),
    ...withdrawals.map((record): ActivityItem => ({ kind: "bridge.withdrawal", record })),
    ...[...upgrades.items, ...chainBatches].map(
      (batch): ActivityItem => ({ kind: "upgrade.batch", batch }),
    ),
  ]
  return items.sort((a, b) => itemStartTime(b) - itemStartTime(a))
}

function withdrawalItem(
  record: WithdrawalRecord,
  sources: FeedSources,
  ctx: FeedContext,
  ops: OperationIndex,
): FeedItem {
  const base = { id: record.localId, ts: bridgeItemTime({ kind: "bridge.withdrawal", record }) }
  const exit = withdrawalExit(record, sources.now)
  const recipient = sources.deposits.records.find(
    (d) => lower(d.sipaAddress) === lower(record.recipient),
  )
  const recovery = fundingRecovery(record, sources.rotations, recipient, ops)
  const running = backupAddRunning(record, sources.rotations, recipient, ops)
  const added = backupAdded(record, sources.rotations, recipient)
  return {
    ...base,
    kind: "withdrawal",
    direction: "out",
    pending:
      !WITHDRAWAL_TERMINAL_PHASES.has(record.phase) ||
      (running && !added) ||
      recovery?.state === "sent" ||
      recovery?.state === "unread",
    record,
    intent: withdrawalIntent(record, recipient),
    delayed:
      isWithdrawalDelayed(record, sources.now) ||
      (exit?.kind === "swap" && exit.reason === "stuck"),
    exit,
    registrationTag: registrationTagForSipa(ctx.registrations, record.recipient, recipient),
    recovery,
    ...(added ? { added: true as const } : {}),
    ...(running ? { running: true as const } : {}),
    fee: backupFee(record, sources.rotations, recipient, ops),
    cost: registrationCost(record, recipient),
  }
}

function depositItems(
  item: Extract<ActivityItem, { kind: "bridge.sipaDeposit" }>,
  sources: FeedSources,
  ctx: FeedContext,
  hide: { linked: (view: DepositView) => boolean; upgradeArrivals: ReadonlySet<string> },
): FeedItem[] {
  const { record, processing, payment } = item
  const address = lower(record.sipaAddress)
  if (hide.upgradeArrivals.has(address)) return []
  const bridgeIn = bridgeInPaying(sources.bridgeIns.records, record.sipaAddress)
  const burn = sources.withdrawals.records.find(
    (r) => r.intent === "migration" && lower(r.recipient) === address,
  )
  const unfunded = isUnfundedSipaDeposit(record)
  if (((!burn || burn.phase === "failed") && unfunded) || hide.linked(item)) return []
  const arriving = !!burn && unfunded
  const exitTime = burn ? burn.endTime ?? burn.startTime : undefined
  const ts =
    exitTime !== undefined
      ? Math.max(arriving ? 0 : bridgeItemTime(item), exitTime + 1)
      : bridgeItemTime(item)
  const tag = registrationTagForDeposit(ctx.registrations, record)
  const offer = depositExitOffer(record, {
    processing,
    registration: registrationFor(ctx.registrations, record.sipaAddress),
    now: sources.now,
  })
  if (isWaitingAtPrevious(record, ctx.previousAccount, offer)) return []
  const subline = sipaReasonShown(processing, record, sources.now)
    ? { reason: processing.reason.kind }
    : offer?.waiting
    ? ("stuck" as const)
    : undefined
  return [
    {
      kind: "deposit",
      id: payment ? `${record.sipaAddress}:${payment}` : record.sipaAddress,
      ts,
      direction: "in",
      pending: !isSettledSipaPhase(record.phase),
      record,
      ...(payment ? { payment } : {}),
      processing,
      intent: tag
        ? "registration"
        : burn
        ? "migration"
        : isAccountMoveSipa(record)
        ? "backup"
        : "deposit",
      ...(isStoppedBackupDeposit(record)
        ? { stopped: true as const }
        : isAddedBackupDeposit(record)
        ? { added: true as const }
        : {}),
      tag,
      offer,
      subline,
      arriving: arriving ? { net: burn && migrationAmounts(burn)?.netAtomic } : undefined,
      ...(bridgeIn ? { bridgeIn } : {}),
    },
  ]
}

function bridgeInItems(sources: FeedSources): FeedItem[] {
  const deposits = new Map(sources.deposits.records.map((d) => [lower(d.sipaAddress), d]))
  return sources.bridgeIns.records.flatMap((record): FeedItem[] => {
    if (!record.originTxHash) return []
    const deposit = !record.pays && deposits.get(lower(record.recipient))
    if (bridgeInDelivers(record) && deposit && !isUnfundedSipaDeposit(deposit)) return []
    return [
      {
        kind: "bridgeIn",
        id: record.id,
        ts: record.startTime,
        direction: record.pays ? "out" : "in",
        pending: record.status === "pending" || (!record.pays && record.status === "filled"),
        record,
        ...(record.pays && { pays: record.pays }),
      },
    ]
  })
}

function groupItems(groups: readonly WithdrawalGroup[], now: number): FeedItem[] {
  return groups.map((group): FeedItem => {
    const named = [group.legs.gas, group.legs.funds].flatMap((r) => r ?? [])
    const legs = named.length ? named : group.records
    const delayed = legs.find((r) => {
      const exit = withdrawalExit(r, now)
      return isWithdrawalDelayed(r, now) || (exit?.kind === "swap" && exit.reason === "stuck")
    })
    const exit = legs.flatMap((record) => {
      const offer = withdrawalExit(record, now)
      return offer ? [{ record, exit: offer }] : []
    })[0]
    return {
      kind: "withdrawalGroup",
      id: group.groupId,
      ts: withdrawalGroupTime(group),
      direction: "out",
      pending: !isWithdrawalGroupTerminal(group),
      group,
      head: group.legs.gas ?? group.records[0],
      delayed,
      exit,
      unsent: isFundsLegUnsent(group),
    }
  })
}

export function arrivingFunds(input: {
  deposits: readonly SipaDeposit[]
  burns: readonly WithdrawalRecord[]
  moves: readonly MoveRecord[]
  holdingPrices?: ReadonlyMap<string, HoldingPrice>
  savingsTokens?: ReadonlyMap<string, string>
  investTokens?: ReadonlySet<string>
  savingsUnknown?: boolean
  rows: readonly Transaction[]
  balanceReadAt?: BalanceReadAt
  upgradeRecipients?: ReadonlySet<string>
  oldVersions?: ArrivingFunds
  backupMove?: BackupMove
  previousAccount?: string
}): Arriving {
  const { deposits, burns, moves, holdingPrices, balanceReadAt = {} } = input
  const { backupMove } = input
  const upgrades = input.upgradeRecipients ?? new Set<string>()
  let main = (input.oldVersions?.main ?? 0n) + (backupMove?.main ?? 0n)
  let savings = input.oldVersions?.savings ?? 0n
  const vaultSwapping = new Map<string, bigint>()
  const savingsInto = new Map<string, bigint>()
  const into = (holdingId: string, usd: bigint) => {
    if (usd === 0n) return
    savings += usd
    savingsInto.set(holdingId, (savingsInto.get(holdingId) ?? 0n) + usd)
  }
  const worth = (holdingId: string, shares: bigint) => {
    const price = holdingPrices?.get(holdingId)
    return price ? holdingUsd(shares, price) : 0n
  }
  for (const [holdingId, shares] of backupMove?.shares ?? [])
    into(holdingId, worth(holdingId, shares))
  const readAt = (holdingId: string | undefined) =>
    (holdingId === undefined ? balanceReadAt.main : balanceReadAt.holdings?.get(holdingId)) ?? 0
  const swept = (record: SipaDeposit) => record.phase === "pendingClaim" && record.netAmount != null
  const spent = (record: SipaDeposit) =>
    !!record.pendingSweeps?.some((s) => s.inboxIndex === record.inboxIndex && s.spent)
  const depositBySipa = new Map(deposits.map((d) => [lower(d.sipaAddress), d] as const))
  const left = (burn?: WithdrawalRecord) =>
    !!burn && burn.phase !== "submitting" && burn.phase !== "failed"
  const held = ({ claimLanded, inboxIndex }: SipaDeposit, holdingId: string | undefined) =>
    !!claimLanded && claimLanded.inboxIndex === inboxIndex && readAt(holdingId) >= claimLanded.at
  const previous = input.previousAccount && lower(input.previousAccount)
  for (const record of deposits) {
    const upgrade = isAccountMoveSipa(record) || upgrades.has(lower(record.sipaAddress))
    const toPrevious = !!previous && lower(record.recipientL2Address ?? "") === previous
    if (!swept(record) || spent(record) || upgrade || toPrevious || input.savingsUnknown) continue
    if (input.investTokens?.has(lower(record.tokenAddress ?? ""))) continue
    const holdingId = input.savingsTokens?.get(lower(record.tokenAddress ?? ""))
    if (held(record, holdingId)) continue
    const net = BigInt(record.netAmount!)
    if (holdingId === undefined) main += net
    else into(holdingId, worth(holdingId, net))
  }
  for (const burn of burns) {
    if (burn.intent !== "migration" || !left(burn)) continue
    const arrival = depositBySipa.get(lower(burn.recipient))
    if (
      arrival &&
      (swept(arrival) || isSettledSipaPhase(arrival.phase) || neverCreditsL2(arrival.phase))
    )
      continue
    main += migrationAmounts(burn)?.netAtomic ?? 0n
  }
  const burnById = new Map(burns.map((burn) => [burn.localId, burn] as const))
  for (const move of moves) {
    if (move.replayedFrom !== undefined) continue
    const holding = landsIn(move)
    const claimedAt = move.phase === "claimed" ? move.endTime : undefined
    const unread = claimedAt !== undefined && readAt(holding) < claimedAt
    if (isMoveSettled(move) && !unread) continue
    const local = move.withdrawalLocalId
    if (local !== undefined && !left(burnById.get(local))) continue
    const landed = move.deposit?.amount
    if (holding === undefined) {
      main += landed ?? move.quote?.conversionOut ?? 0n
      continue
    }
    const price = holdingPrices?.get(holding)
    if (!price) continue
    const usd =
      landed !== undefined
        ? holdingUsd(landed, price)
        : assetUsd(move.quote?.conversionOut ?? 0n, price)
    into(holding, usd)
    if (move.intoHoldingId !== undefined)
      vaultSwapping.set(move.holdingId, (vaultSwapping.get(move.holdingId) ?? 0n) + usd)
  }
  for (const tx of input.rows) {
    const inbound = tx.action === PaylinkActionEnum.CLAIM || tx.action === "faucet"
    if (tx.status !== "pending" || !inbound || !("token" in tx) || !tx.token) continue
    if (tx.token.hasUnknownAmount) continue
    const { decimals } = tx.token
    const scale = DEFAULT_DECIMALS - decimals
    main += scale >= 0 ? tx.amountAtomic * 10n ** BigInt(scale) : tx.amountAtomic
  }
  return { main, savings, vaultSwapping, savingsInto }
}

const SETTLED_MOVE: ReadonlySet<MoveState["kind"]> = new Set(["done", "failed", "recovered"])

function moveItems(
  moves: readonly MoveRecord[],
  withdrawals: readonly WithdrawalRecord[],
  now: number,
): { items: MoveItem[]; burns: ReadonlyMap<string, MoveRecord> } {
  const burns = new Map<string, MoveRecord>()
  const items = moves.flatMap((move): MoveItem[] => {
    if (move.phase === "dropped") return []
    const burn = burnForMove(move, withdrawals)
    if (burn) burns.set(burn.localId, move)
    const state = selectMoveState(move, move.withdrawalLocalId ? burn : undefined, now)
    return [
      {
        kind: "move",
        id: `move:${move.id}`,
        ts: burn ? bridgeItemTime({ kind: "bridge.withdrawal", record: burn }) : move.startTime,
        direction: landsIn(move) === undefined ? "in" : "out",
        pending: !SETTLED_MOVE.has(state.kind),
        move,
        ...(burn ? { burn } : {}),
        state,
      },
    ]
  })
  return { items, burns }
}

export function selectFeed(sources: FeedSources, ctx: FeedContext): Feed {
  const { now } = sources
  const rows = sources.rows.records
  const directory = directoryOf(ctx.contacts.rows)
  const bridge = bridgeOf(sources)
  const deposits = sources.deposits.records
  const withdrawals = sources.withdrawals.records
  const moves = sources.moves.records
  const holdingMoves = moveItems(moves, withdrawals, now)
  const groups = withdrawalGroupsOf(withdrawals)
  const upgradeRuns = upgradeRunsOf(bridge)
  const views = bridge.filter((item): item is DepositView => item.kind === "bridge.sipaDeposit")
  const paidBy = (request: PaymentRequest) => paidLinkDeposit(request, views)
  const hide = {
    linked: requestLinkedDeposits(sources.requests, paidBy),
    upgradeArrivals: upgradeRecipients(bridge),
  }
  const burnFunded = new Set(
    withdrawals.filter((r) => r.intent === "registration").map((r) => lower(r.recipient)),
  )
  const { registration } = ctx
  const ops = operationIndex(sources.operations.records)
  const links = sources.links.records
  const statusByHash = new Map(
    rows.flatMap((tx) => (tx.txHash ? [[lower(tx.txHash), tx.status] as const] : [])),
  )
  const funded = fundingKeys(links)
  const clockSec = ctx.chainNowSec ?? Math.floor(now / 1000)
  const items: FeedItem[] = [
    ...requestItems(sources.requests, rows, deposits, directory, ctx, now, paidBy),
    ...linkItems(links, ops, statusByHash, { now }, ctx),
    ...txItems(rows, sources.requests, directory, funded, clockSec, ctx),
    ...upgradeRuns.map(
      (run): FeedItem => ({
        kind: "upgrade",
        id: `upgrade-run:${run.run}`,
        ts: run.time,
        direction: "in",
        pending: !run.settled,
        run,
      }),
    ),
    ...sources.oldVersionWithdrawals.map(
      (record): FeedItem => ({
        kind: "oldVersionWithdrawal",
        id: `old-version-withdrawal:${record.id}`,
        ts: record.startTime,
        direction: "out",
        pending: record.phase === "sending",
        record,
      }),
    ),
    ...groupItems(groups, now),
    ...bridgeInItems(sources),
    ...bridge.flatMap((item): FeedItem[] => {
      if (item.kind === "bridge.withdrawal") {
        const { record } = item
        if (record.groupId || holdingMoves.burns.has(record.localId)) return []
        if (record.skyMove || record.vaultMove) return []
        return [withdrawalItem(record, sources, ctx, ops)]
      }
      if (item.kind === "bridge.sipaDeposit") return depositItems(item, sources, ctx, hide)
      return []
    }),
    ...holdingMoves.items,
    ...(registration && !burnFunded.has(lower(registration.sipaAddress))
      ? [
          {
            kind: "registration" as const,
            id: "registration-deposit",
            ts: registration.ts,
            direction: "in" as const,
            pending: true,
          },
        ]
      : []),
  ]
    .filter((item) => sources.cutoff === undefined || item.ts >= sources.cutoff)
    .sort((a, b) => b.ts - a.ts)

  const burns = new Map(withdrawals.map((record) => [record.localId, record] as const))
  const movesRead = sources.moves.loaded && !sources.moves.failed
  const movesSettled =
    movesRead && sources.withdrawals.hydrated && (ctx.activating === true || !sources.syncing)
  return {
    items,
    cancelled: cancelledRequestItems(sources.requests, directory, now),
    bridge,
    groups,
    upgradeRuns,
    hydrated:
      sources.rows.loaded &&
      !sources.rows.failed &&
      sources.links.loaded &&
      !sources.links.failed &&
      sources.operations.loaded &&
      !sources.operations.failed &&
      sources.requestsLoaded !== false &&
      sources.deposits.loaded &&
      !sources.deposits.failed &&
      sources.upgrades.loaded &&
      sources.bridgeIns.hydrated &&
      movesSettled &&
      (ctx.contacts.hydrated || ctx.contacts.failed),
    requestsUnavailable: ctx.contacts.failed,
    oldVersionWithdrawalsUnread: sources.oldVersionWithdrawalsUnread === true,
    arriving: arrivingFunds({
      deposits,
      burns: withdrawals,
      moves,
      holdingPrices: ctx.holdingPrices,
      savingsTokens: ctx.savingsTokens,
      investTokens: ctx.investTokens,
      savingsUnknown: ctx.savingsUnknown,
      rows,
      balanceReadAt: ctx.balanceReadAt,
      upgradeRecipients: sources.upgrades.recipients,
      oldVersions: ctx.oldVersions,
      backupMove: ctx.backupMove,
      previousAccount: ctx.previousAccount,
    }),
    upgradesLoaded: sources.upgrades.loaded,
    savings: {
      items: holdingMoves.items
        .map((item) => ({ ...item, direction: item.move.direction }))
        .sort((a, b) => b.ts - a.ts),
      hydrated:
        movesSettled && (moves.length > 0 || sources.movesReplayed || ctx.activating === true),
    },
    csv: {
      transactions: rows,
      links: links.map((link) => ({
        link,
        status: FUNDING_STATUS[withOperation(link, ops).funding],
      })),
      items: bridge,
      moveBurns: new Map(
        [...holdingMoves.burns].flatMap(([localId, move]) =>
          move.intoHoldingId === undefined ? [[localId, move.direction] as const] : [],
        ),
      ),
      unburnedMoves: holdingMoves.items.flatMap(({ move, burn }) =>
        !burn && move.intoHoldingId === undefined ? [move] : [],
      ),
      requests: sources.requests,
      bridgeIns: sources.bridgeIns.records,
    },
    savingsCsv: { moves, burns, prices: ctx.holdingPrices ?? new Map() },
  }
}

export const isUnpaidRequest = (item: FeedItem) => item.kind === "request"

export const isIncomingRequest = (item: FeedItem) =>
  item.kind === "request" && item.role === "incoming"

export function selectHome(feed: Feed): { requests: FeedItem[]; feed: FeedItem[] } {
  return {
    requests: feed.items.filter(isIncomingRequest),
    feed: feed.items.filter((item) => !isIncomingRequest(item)),
  }
}

export type ActivityFilter = "All" | "Sent" | "Received" | "Pending"

export function matchesFilter(item: Base & { kind?: string }, filter: ActivityFilter): boolean {
  const unpaid = item.kind === "request"
  if (filter === "Sent") return item.direction === "out" && !unpaid
  if (filter === "Received") return item.direction === "in" && !unpaid
  if (filter === "Pending") return item.pending
  return true
}

export function selectActivity<T extends Base & { kind?: string }>(
  items: readonly T[],
  filter: ActivityFilter,
): T[] {
  return items.filter((item) => matchesFilter(item, filter))
}

export function selectRequests(feed: Feed): { sent: FeedItem[]; received: FeedItem[] } {
  const unpaid = feed.items.filter(isUnpaidRequest)
  return {
    sent: unpaid.filter((item) => !isIncomingRequest(item)),
    received: unpaid.filter(isIncomingRequest),
  }
}

export const CANCELLED_ROW_MS = 1_850

export function selectRequestRows(
  feed: Feed,
  now: number,
): { sent: FeedItem[]; received: FeedItem[]; leaving: ReadonlySet<string> } {
  const { sent, received } = selectRequests(feed)
  const going = feed.cancelled.filter(
    (item) =>
      item.kind === "request" &&
      item.request.cancelledAt !== undefined &&
      now - item.request.cancelledAt < CANCELLED_ROW_MS,
  )
  if (going.length === 0) return { sent, received, leaving: new Set() }
  return {
    sent: [...sent, ...going].sort((a, b) => b.ts - a.ts),
    received,
    leaving: new Set(going.map((item) => item.id)),
  }
}
