import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { ActivityListRow, GradientInitialAvatar, avatarColors } from "@obsidion/web-ds"
import {
  ActivityFeed,
  SIPADepositStore,
  TransactionStorage,
  RequestStorage,
  buildPaidLinkRows,
  buildRequestRows,
  depositAmounts,
  globalEventEmitter,
  isWithdrawalDelayed,
  payerForPaidLink,
  requestLinkedSipaAddresses,
  useAssetContext,
  useCachedRecords,
  useContactsDirectory,
  withoutPaidLinkReceives,
  type ActivityItem,
  type BridgeActivityItem,
  type PaymentRequest,
  type RequestRowView,
  type SIPADepositRecord,
  type Transaction,
  type WithdrawalRecord,
  canonicalTokenSymbol,
} from "@obsidion/front-core"
import {
  cancelRequestById,
  declineRequestById,
  remindRequestById,
} from "../../features/contacts/requestActions"
import { loadWalletIdentity } from "../../features/identity/walletIdentity"
import { RequestLinkDetailModal } from "../../features/requests/RequestLinkDetailModal"
import { useWithdrawals } from "../../features/withdraw/useWithdrawals"
import { getWithdrawalStore } from "../../features/withdraw/withdrawGateway"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { rowTimestamp, shortAddr } from "../format"
import { buildActivityRows, isUnfundedSipaDeposit, type ActivityRowView } from "./activityView"
import { DepositDetailModal } from "./DepositDetailModal"
import { TxDetailModal } from "./TxDetailModal"
import { WithdrawalDetailModal } from "./WithdrawalDetailModal"

/** One feed instance per page load, unioning SIPA deposits + withdrawals. */
function getActivityFeed(): ActivityFeed {
  return ActivityFeed.get(SIPADepositStore.get(webStorage), getWithdrawalStore())
}

const WITHDRAWAL_PHASE_LABEL: Record<WithdrawalRecord["phase"], string | undefined> = {
  submitting: "Pending",
  l2_mined: "Finalizing",
  awaiting_proven: "Finalizing",
  finalizing_l1: "Finalizing",
  done: undefined,
  failed: "Failed",
}

function WithdrawalRow({
  record,
  onCheckAgain,
  onOpen,
}: {
  record: WithdrawalRecord
  onCheckAgain: (l2TxHash: string) => void
  onOpen: () => void
}) {
  const delayed = isWithdrawalDelayed(record)
  const statusLabel = delayed ? "Pending" : WITHDRAWAL_PHASE_LABEL[record.phase]
  return (
    <ActivityListRow
      counterparty={record.recipientAlias ?? shortAddr(record.recipient)}
      counterpartyBadge="Withdrawal"
      timestamp={
        delayed ? "Taking longer than usual" : rowTimestamp(record.endTime ?? record.startTime)
      }
      amount={`-${record.amount} ${canonicalTokenSymbol(record.tokenSymbol)}`}
      statusLabel={statusLabel}
      avatarIcon="wallet"
      onClick={onOpen}
      ariaLabel="Open withdrawal details"
      actions={
        delayed && record.l2TxHash
          ? [{ title: "Check again", onClick: () => onCheckAgain(record.l2TxHash!) }]
          : []
      }
    />
  )
}

function DepositRow({ record, onOpen }: { record: SIPADepositRecord; onOpen: () => void }) {
  const pending = record.phase !== "claimed"
  const amounts = depositAmounts(record)
  // Net zero means the L1 amount is not known yet, never a real zero — sub-fee-floor
  // deposits can't be swept. Show an unknown state instead of "+0".
  const known = amounts.netAtomic > 0n
  return (
    <ActivityListRow
      counterparty="Deposit"
      timestamp={rowTimestamp(record.endTime ?? record.startTime)}
      amount={
        known
          ? `+${amounts.netDisplay} ${canonicalTokenSymbol(record.tokenSymbol)}`
          : "Detecting amount…"
      }
      statusLabel={pending ? "Pending" : undefined}
      avatarIcon="arrow-down-circle"
      onClick={onOpen}
      ariaLabel="Open deposit details"
    />
  )
}

function bridgeItemTime(item: BridgeActivityItem): number {
  return item.record.endTime ?? item.record.startTime
}

/** Actionable pending-request row — mobile's Decline/Send, Cancel/Remind, Cancel action sets. */
export function RequestRow({
  row,
  reminded,
  onDecline,
  onSend,
  onCancel,
  onRemind,
  onOpen,
}: {
  row: RequestRowView
  reminded: boolean
  onDecline: (id: string) => void
  onSend: (row: RequestRowView) => void
  onCancel: (id: string) => void
  onRemind: (id: string) => void
  onOpen?: () => void
}) {
  const actions =
    row.kind === "incoming"
      ? [
          { title: "Decline", onClick: () => onDecline(row.id) },
          { title: "Send", actionStyle: "gradient" as const, onClick: () => onSend(row) },
        ]
      : row.kind === "outgoingContact"
      ? [
          { title: "Cancel", onClick: () => onCancel(row.id) },
          {
            title: reminded ? "Reminder sent" : "Remind",
            actionStyle: "gradient" as const,
            onClick: () => !reminded && onRemind(row.id),
          },
        ]
      : [{ title: "Cancel", onClick: () => onCancel(row.id) }]
  const content = (
    <ActivityListRow
      counterparty={row.counterparty}
      counterpartyBadge="Requested"
      timestamp={rowTimestamp(row.timestampMs)}
      amount={row.amount}
      statusLabel={row.statusLabel}
      avatarIcon={row.kind === "outgoingLink" ? "link" : undefined}
      avatar={
        row.contactTag ? (
          <GradientInitialAvatar
            name={row.contactTag}
            colors={avatarColors(row.contactTag)}
            size={44}
          />
        ) : undefined
      }
      actions={actions}
      onClick={onOpen}
      ariaLabel={onOpen ? "Open request link details" : undefined}
    />
  )
  return content
}

export interface ActivityEntry {
  ts: number
  direction: "in" | "out"
  pending: boolean
  node: ReactNode
}

export interface ActivityEntriesState {
  entries: ActivityEntry[]
  /** True once every source has served its last-known state from storage. */
  hydrated: boolean
  detailModals: ReactNode
}

/**
 * The unified activity feed, newest first: L2 transactions (contact-enriched)
 * interleaved with SIPA deposits and L2→L1 withdrawals. Mounting also arms the
 * withdrawal chain watcher via useWithdrawals, so in-flight records left by a
 * closed tab resume advancing wherever the feed renders. `hydrated` gates the
 * empty state: until every persisted source has been read back, an empty feed
 * means "still loading", not "no activity".
 *
 * `TxDetailModal` and `RequestLinkDetailModal` live here so Home and Activity share one open/close
 * path instead of duplicating the state plumbing. A verified receive that fulfills an outgoing link
 * is omitted — the paid-link row is the canonical incoming entry; the detail modal's Paid by row
 * comes from `payerForPaidLink`.
 */
export function useActivityEntries(): ActivityEntriesState {
  const navigate = useNavigate()
  const directory = useContactsDirectory()
  const { tokenService } = useAssetContext()
  const { checkAgain, hydrated: withdrawalsHydrated } = useWithdrawals()
  const feed = useMemo(getActivityFeed, [])
  const { hydrated: depositsHydrated } = useCachedRecords(
    useMemo(() => SIPADepositStore.get(webStorage), []),
  )
  const [items, setItems] = useState<ActivityItem[]>(() => feed.list())
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [transactionsHydrated, setTransactionsHydrated] = useState(false)
  const [requests, setRequests] = useState<PaymentRequest[]>([])
  const [requestsHydrated, setRequestsHydrated] = useState(false)
  const [remindedIds, setRemindedIds] = useState<ReadonlySet<string>>(new Set())
  const [detail, setDetail] = useState<ActivityRowView | null>(null)
  // Held by id, not by value: the tracker advances the record while the sheet is
  // open and the ladder has to follow it.
  const [withdrawalDetailId, setWithdrawalDetailId] = useState<string | null>(null)
  const [depositDetail, setDepositDetail] = useState<SIPADepositRecord | null>(null)
  const [requestLinkDetail, setRequestLinkDetail] = useState<PaymentRequest | null>(null)

  useEffect(() => feed.onChanged(setItems), [feed])

  useEffect(() => {
    const storage = webStorage
    const load = () =>
      TransactionStorage.get(storage)
        .getTransactions()
        .then(setTransactions)
        .catch(() => setTransactions([]))
        .finally(() => setTransactionsHydrated(true))
    void load()
    const onUpdate = () => void load()
    globalEventEmitter.onTransactionsUpdated(onUpdate)
    return () => globalEventEmitter.offTransactionsUpdated(onUpdate)
  }, [])

  useEffect(() => {
    const store = RequestStorage.get()
    const load = () =>
      store
        .list()
        .then(setRequests)
        .catch(() => setRequests([]))
        .finally(() => setRequestsHydrated(true))
    void load()
    return store.subscribe(() => void load())
  }, [])

  const onDecline = useCallback((id: string) => void declineRequestById(id).catch(console.warn), [])
  const onCancel = useCallback((id: string) => void cancelRequestById(id).catch(console.warn), [])
  const onSend = useCallback(
    (row: RequestRowView) =>
      // Request context rides router state: ContactPayScreen prefills the amount, works for an
      // unsaved requester tag, and fulfills the request after the send lands.
      navigate(`/contacts/${encodeURIComponent(row.contactTag ?? "")}/send`, {
        state: { request: { id: row.id, tag: row.contactTag, amount: row.amountValue } },
      }),
    [navigate],
  )
  const onRemind = useCallback(
    (id: string) => {
      void remindRequestById(id, tokenService?.tokenAddress?.toString())
        .then((ok) => ok && setRemindedIds((prev) => new Set(prev).add(id)))
        .catch(console.warn)
    },
    [tokenService],
  )

  const rows = useMemo(() => {
    const visible = withoutPaidLinkReceives(transactions, requests)
    return buildActivityRows(visible, directory)
    // directory is a fresh object each render; contacts is the state that actually feeds the rows.
  }, [transactions, requests, directory.contacts])
  const requestRows = useMemo(() => buildRequestRows(requests, Date.now()), [requests])
  const requestsById = useMemo(
    () => new Map(requests.map((request) => [request.id, request])),
    [requests],
  )
  const sipaRecords = useMemo(
    () => items.flatMap((item) => (item.kind === "bridge.sipaDeposit" ? [item.record] : [])),
    [items],
  )
  const paidLinkRows = useMemo(
    () => buildPaidLinkRows(requests, sipaRecords, transactions),
    [requests, sipaRecords, transactions],
  )

  const payerForRequest = useCallback(
    (request: PaymentRequest) => payerForPaidLink(request, transactions, directory),
    // directory is a fresh object each render; contacts is the state that actually feeds resolution.
    [transactions, directory.contacts],
  )

  const openLinkDetail = (id: string) => {
    const request = requestsById.get(id)
    if (request) setRequestLinkDetail(request)
  }

  // Request-link SIPAs render as the request row, not a generic deposit.
  const linkedSipas = requestLinkedSipaAddresses(requests)

  const withdrawalDetail =
    items.find(
      (item): item is Extract<ActivityItem, { kind: "bridge.withdrawal" }> =>
        item.kind === "bridge.withdrawal" && item.record.localId === withdrawalDetailId,
    )?.record ?? null

  const entries: ActivityEntry[] = [
    ...requestRows.map((row) => ({
      ts: row.timestampMs,
      direction: row.direction,
      pending: true,
      node: (
        <RequestRow
          key={row.id}
          row={row}
          reminded={remindedIds.has(row.id)}
          onDecline={onDecline}
          onSend={onSend}
          onCancel={onCancel}
          onRemind={onRemind}
          onOpen={row.kind === "outgoingLink" ? () => openLinkDetail(row.id) : undefined}
        />
      ),
    })),
    ...paidLinkRows.map((row) => ({
      ts: row.timestampMs,
      direction: "in" as const,
      pending: false,
      node: (
        <ActivityListRow
          key={row.id}
          counterparty={row.counterparty}
          counterpartyBadge="Requested"
          timestamp={rowTimestamp(row.timestampMs)}
          amount={row.amount}
          statusLabel="Paid"
          avatarIcon="link"
          onClick={() => openLinkDetail(row.id)}
          ariaLabel="Open request link details"
        />
      ),
    })),
    ...rows.map((row) => ({
      ts: row.timestampMs,
      direction: (row.amount.trim().startsWith("+") ? "in" : "out") as "in" | "out",
      pending: row.statusLabel === "Pending",
      node: (
        <button
          key={row.id}
          type="button"
          className="zkm-btn-reset zkm-pressable"
          style={{ width: "100%", display: "block", textAlign: "inherit" }}
          onClick={() => setDetail(row)}
        >
          <ActivityListRow
            counterparty={row.counterparty}
            timestamp={row.timestamp}
            amount={row.amount}
            statusLabel={row.statusLabel}
            avatarIcon={row.avatarIcon}
            avatar={
              row.contact ? (
                <GradientInitialAvatar
                  name={row.contact.name}
                  colors={avatarColors(row.contact.id)}
                  size={44}
                />
              ) : undefined
            }
          />
        </button>
      ),
    })),
    ...items.flatMap((item): ActivityEntry[] => {
      if (item.kind === "bridge.withdrawal") {
        return [
          {
            ts: bridgeItemTime(item),
            direction: "out",
            pending: item.record.phase !== "done" && item.record.phase !== "failed",
            node: (
              <WithdrawalRow
                key={item.record.localId}
                record={item.record}
                onCheckAgain={(hash) => void checkAgain(hash)}
                onOpen={() => setWithdrawalDetailId(item.record.localId)}
              />
            ),
          },
        ]
      }
      if (item.kind === "bridge.sipaDeposit") {
        if (
          isUnfundedSipaDeposit(item.record) ||
          linkedSipas.has(item.record.sipaAddress.toLowerCase())
        ) {
          return []
        }
        return [
          {
            ts: bridgeItemTime(item),
            direction: "in",
            pending: item.record.phase !== "claimed",
            node: (
              <DepositRow
                key={item.record.sipaAddress}
                record={item.record}
                onOpen={() => setDepositDetail(item.record)}
              />
            ),
          },
        ]
      }
      return []
    }),
  ].sort((a, b) => b.ts - a.ts)

  return {
    entries,
    hydrated: depositsHydrated && withdrawalsHydrated && transactionsHydrated && requestsHydrated,
    detailModals: (
      <>
        {detail && <TxDetailModal row={detail} onClose={() => setDetail(null)} />}
        {withdrawalDetail && (
          <WithdrawalDetailModal
            record={withdrawalDetail}
            onClose={() => setWithdrawalDetailId(null)}
            onCheckAgain={(hash) => void checkAgain(hash)}
          />
        )}
        {depositDetail && (
          <DepositDetailModal record={depositDetail} onClose={() => setDepositDetail(null)} />
        )}
        {requestLinkDetail && (
          <RequestLinkDetailModal
            request={requestLinkDetail}
            requesterTag={loadWalletIdentity()?.handle ?? ""}
            payer={payerForRequest(requestLinkDetail)}
            onClose={() => setRequestLinkDetail(null)}
          />
        )}
      </>
    ),
  }
}
