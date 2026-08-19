import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { GradientInitialAvatar, TransactionCard, avatarColors } from "@obsidion/web-ds"
import {
  ActivityFeed,
  SIPADepositStore,
  TransactionStorage,
  RequestStorage,
  buildPaidLinkRows,
  buildRequestRows,
  buildRequestShareUrl,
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
import {
  buildActivityRows,
  isUnfundedSipaDeposit,
  linkFragmentOf,
  type ActivityRowView,
} from "./activityView"
import { DepositDetailModal } from "./DepositDetailModal"
import { TxDetailModal } from "./TxDetailModal"
import { WithdrawalDetailModal } from "./WithdrawalDetailModal"

/** One feed instance per page load, unioning SIPA deposits + withdrawals. */
function getActivityFeed(): ActivityFeed {
  return ActivityFeed.get(SIPADepositStore.get(webStorage), getWithdrawalStore())
}

function withdrawalCardStatus(
  phase: WithdrawalRecord["phase"],
): "processing" | "completed" | "cancelled" {
  if (phase === "done") return "completed"
  if (phase === "failed") return "cancelled"
  return "processing"
}

function WithdrawalCard({
  record,
  onCheckAgain,
  onOpen,
}: {
  record: WithdrawalRecord
  onCheckAgain: (l2TxHash: string) => void
  onOpen: () => void
}) {
  const delayed = isWithdrawalDelayed(record)
  const status = withdrawalCardStatus(record.phase)
  return (
    <TransactionCard
      kind="withdrawal"
      status={status}
      title={record.recipientAlias ?? "External wallet"}
      subLabel={
        status === "processing"
          ? delayed
            ? "Taking longer than usual"
            : "Sending..."
          : shortAddr(record.recipient)
      }
      amount={`-${record.amount} ${record.tokenSymbol}`}
      timestamp={rowTimestamp(record.endTime ?? record.startTime)}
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

function DepositCard({ record, onOpen }: { record: SIPADepositRecord; onOpen: () => void }) {
  const claimed = record.phase === "claimed"
  const amounts = depositAmounts(record)
  // Net zero means the L1 amount is not known yet, never a real zero — sub-fee-floor
  // deposits can't be swept. Show an unknown state instead of "+0".
  const known = amounts.netAtomic > 0n
  const source = record.fundingFromAddress ?? record.walletAddress
  return (
    <TransactionCard
      kind="deposit"
      status={claimed ? "completed" : "processing"}
      title="External wallet"
      subLabel={claimed ? (source ? shortAddr(source) : undefined) : "Receiving..."}
      amount={known ? `+${amounts.netDisplay} ${record.tokenSymbol}` : "Detecting amount…"}
      timestamp={rowTimestamp(record.endTime ?? record.startTime)}
      onClick={onOpen}
      ariaLabel="Open deposit details"
    />
  )
}

function bridgeItemTime(item: BridgeActivityItem): number {
  return item.record.endTime ?? item.record.startTime
}

/**
 * Actionable pending-request card. Decline/Send only on the incoming request (the other
 * person initiated it); anything the user created offers Cancel/Remind.
 */
export function RequestCard({
  row,
  reminded,
  busy,
  onDecline,
  onSend,
  onCancel,
  onRemind,
  onOpen,
}: {
  row: RequestRowView
  reminded: boolean
  busy: boolean
  onDecline: (id: string) => void
  onSend: (row: RequestRowView) => void
  onCancel: (id: string) => void
  onRemind: (id: string) => void
  onOpen?: () => void
}) {
  const isLink = row.kind === "outgoingLink"
  const actions =
    row.kind === "incoming"
      ? [
          { title: "Decline", onClick: () => onDecline(row.id) },
          { title: "Send", actionStyle: "gradient" as const, onClick: () => onSend(row) },
        ]
      : [
          { title: "Cancel", onClick: () => onCancel(row.id) },
          {
            title: reminded ? (isLink ? "Link copied" : "Reminder sent") : "Remind",
            actionStyle: "gradient" as const,
            onClick: () => !reminded && onRemind(row.id),
          },
        ]
  return (
    <TransactionCard
      kind={isLink ? "paylinkRequest" : row.kind === "incoming" ? "send" : "receive"}
      status="active"
      title={isLink ? "Requested via paylink" : row.counterparty}
      subLabel={rowTimestamp(row.timestampMs)}
      amount={row.amount}
      chip={
        row.kind === "incoming" ? "You owe" : row.kind === "outgoingContact" ? "Owes you" : "Unpaid"
      }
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
      actionsBusy={busy}
      onClick={onOpen}
      ariaLabel={onOpen ? "Open request link details" : undefined}
    />
  )
}

export interface ActivityEntry {
  ts: number
  /** True for cards awaiting the user's action — the Activity Pending tab's population. */
  actionable: boolean
  node: ReactNode
}

export interface ActivityEntriesState {
  entries: ActivityEntry[]
  /** True once every source has served its last-known state from storage. */
  hydrated: boolean
  /** True when a persisted source failed to read back; `retry` re-runs the failed loads. */
  loadFailed: boolean
  retry: () => void
  detailModals: ReactNode
}

/**
 * The unified activity feed, newest first: L2 transactions (contact-enriched)
 * interleaved with SIPA deposits and L2→L1 withdrawals, every row rendered as
 * the shared Transaction Card. Mounting also arms the withdrawal chain watcher
 * via useWithdrawals, so in-flight records left by a closed tab resume
 * advancing wherever the feed renders. `hydrated` gates the empty state: until
 * every persisted source has been read back, an empty feed means "still
 * loading", not "no activity".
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
  const [loadFailed, setLoadFailed] = useState(false)
  const [loadNonce, setLoadNonce] = useState(0)
  const [remindedIds, setRemindedIds] = useState<ReadonlySet<string>>(new Set())
  // Rows whose Decline / Cancel / Remind is in flight — the card's action row disables.
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set())
  const [copiedLinkIds, setCopiedLinkIds] = useState<ReadonlySet<string>>(new Set())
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
        .then((rows) => {
          setTransactions(rows)
          setLoadFailed(false)
        })
        .catch(() => setLoadFailed(true))
        .finally(() => setTransactionsHydrated(true))
    void load()
    const onUpdate = () => void load()
    globalEventEmitter.onTransactionsUpdated(onUpdate)
    return () => globalEventEmitter.offTransactionsUpdated(onUpdate)
  }, [loadNonce])

  useEffect(() => {
    const store = RequestStorage.get()
    const load = () =>
      store
        .list()
        .then(setRequests)
        .catch(() => setLoadFailed(true))
        .finally(() => setRequestsHydrated(true))
    void load()
    return store.subscribe(() => void load())
  }, [loadNonce])

  const retry = useCallback(() => {
    setLoadFailed(false)
    setLoadNonce((n) => n + 1)
  }, [])

  const markBusy = useCallback((id: string, busy: boolean) => {
    setBusyIds((prev) => {
      const next = new Set(prev)
      if (busy) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const onDecline = useCallback(
    (id: string) => {
      markBusy(id, true)
      void declineRequestById(id)
        .catch(console.warn)
        .finally(() => markBusy(id, false))
    },
    [markBusy],
  )
  const onCancel = useCallback(
    (id: string) => {
      markBusy(id, true)
      void cancelRequestById(id)
        .catch(console.warn)
        .finally(() => markBusy(id, false))
    },
    [markBusy],
  )
  const onSend = useCallback(
    (row: RequestRowView) =>
      // Request context rides router state: ContactPayScreen prefills the amount, works for an
      // unsaved requester tag, and fulfills the request after the send lands.
      navigate(`/contacts/${encodeURIComponent(row.contactTag ?? "")}/send`, {
        state: { request: { id: row.id, tag: row.contactTag, amount: row.amountValue } },
      }),
    [navigate],
  )

  const requestsById = useMemo(
    () => new Map(requests.map((request) => [request.id, request])),
    [requests],
  )

  const onRemind = useCallback(
    (id: string) => {
      const request = requestsById.get(id)
      // Link requests have no XMTP channel — reminding re-shares the link itself.
      if (request?.kind === "link") {
        const url = buildRequestShareUrl(
          request,
          loadWalletIdentity()?.handle ?? "",
          location.origin,
        )
        if (!url) return
        void navigator.clipboard
          .writeText(url)
          .then(() => setRemindedIds((prev) => new Set(prev).add(id)))
          .catch(console.warn)
        return
      }
      markBusy(id, true)
      void remindRequestById(id, tokenService?.tokenAddress?.toString())
        .then((ok) => ok && setRemindedIds((prev) => new Set(prev).add(id)))
        .catch(console.warn)
        .finally(() => markBusy(id, false))
    },
    [tokenService, requestsById, markBusy],
  )

  const onCopyPaylink = useCallback((id: string, url: string) => {
    void navigator.clipboard
      .writeText(url)
      .then(() => setCopiedLinkIds((prev) => new Set(prev).add(id)))
      .catch(console.warn)
  }, [])

  const rows = useMemo(() => {
    const visible = withoutPaidLinkReceives(transactions, requests)
    return buildActivityRows(visible, directory)
    // directory is a fresh object each render; contacts is the state that actually feeds the rows.
  }, [transactions, requests, directory.contacts])
  const requestRows = useMemo(() => buildRequestRows(requests, Date.now()), [requests])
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
      actionable: true,
      node: (
        <RequestCard
          key={row.id}
          row={row}
          reminded={remindedIds.has(row.id)}
          busy={busyIds.has(row.id)}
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
      actionable: false,
      node: (
        <TransactionCard
          key={row.id}
          kind="paylinkRequest"
          status="completed"
          title="Requested via paylink"
          amount={row.amount}
          timestamp={rowTimestamp(row.timestampMs)}
          onClick={() => openLinkDetail(row.id)}
          ariaLabel="Open request link details"
        />
      ),
    })),
    ...rows.map((row) => {
      const fragment = row.paylink ? linkFragmentOf(row.paylink) : null
      const unclaimedPaylink = row.cardStatus === "active" && row.paylink
      return {
        ts: row.timestampMs,
        actionable: row.cardStatus === "active",
        node: (
          <TransactionCard
            key={row.id}
            kind={row.kind}
            status={row.cardStatus}
            title={row.title}
            subLabel={row.subLabel}
            amount={row.amount}
            timestamp={row.timestamp}
            chip={row.chip}
            avatar={
              row.contact ? (
                <GradientInitialAvatar
                  name={row.contact.name}
                  colors={avatarColors(row.contact.id)}
                  size={44}
                />
              ) : undefined
            }
            onClick={() => setDetail(row)}
            ariaLabel="Open transaction details"
            actions={
              unclaimedPaylink
                ? [
                    // The reclaim proof and its eligibility window live with the link view.
                    {
                      title: "Cancel",
                      onClick: () => fragment && navigate(`/link#${fragment}`),
                    },
                    {
                      title: copiedLinkIds.has(row.id) ? "Link copied" : "Remind",
                      actionStyle: "gradient" as const,
                      onClick: () =>
                        !copiedLinkIds.has(row.id) && onCopyPaylink(row.id, row.paylink!),
                    },
                  ]
                : []
            }
          />
        ),
      }
    }),
    ...items.flatMap((item): ActivityEntry[] => {
      if (item.kind === "bridge.withdrawal") {
        return [
          {
            ts: bridgeItemTime(item),
            actionable: false,
            node: (
              <WithdrawalCard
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
            actionable: false,
            node: (
              <DepositCard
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
    loadFailed,
    retry,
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
