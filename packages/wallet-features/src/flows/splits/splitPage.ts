/**
 * A split's page: who has paid what, by which way, and who still owes. Each share's request says
 * whether it was paid; the payment that paid it says how and when.
 */
import {
  fulfillingReceive,
  type ContactRow,
  type OperationRecord,
  type PayMethod,
  type PaymentRequest,
  type SipaDeposit,
  type SplitRecord,
  type Transaction,
} from "@obsidion/front-core/headless"
import copy from "../../splits/SplitScreen/SplitScreen.copy"
import { taggedPayerName } from "../../splits/splitPayer"
import { shortL1Addr } from "../l1Address"

/** Who a row names: a tag, a name, the wallet address that paid an open place, or nobody yet. */
export type ShareWho = { tag: string } | { name: string } | { address: string } | { open: true }

/**
 * `claimed`: its payer said they paid another way, and the requester has yet to confirm it.
 * `declined`: its payer won't pay it.
 */
export type ShareStatus = "paid" | "paidOutside" | "claimed" | "declined" | "owed"

export interface SplitShareRow {
  share: number
  who: ShareWho
  amount: bigint
  status: ShareStatus
  /** How a paid share was paid: in zk.money, or from a crypto wallet. */
  via?: "zkMoney" | "wallet"
  /** When it was paid, where the payment says. */
  at?: number
  /** The way a payer said they paid with, while it is still saved. */
  method?: PayMethod
  /** The requester can still mark it paid: its request is open, and the split is not cancelled. */
  markable?: true
}

export interface SplitPageView {
  count: number
  paidCount: number
  /** What the shares add up to, and what of it is paid. */
  owed: bigint
  paid: bigint
  /** Every share asks the same amount. */
  even: boolean
  /** The paid shares, in the order they were paid. */
  paidRows: readonly SplitShareRow[]
  /**
   * The shares still to pay, in the split's order: claimed ones first. An open place shows here once
   * its payer says they paid, so the requester can confirm it.
   */
  owing: readonly SplitShareRow[]
  /** The open places nobody has paid or said they paid yet, in the split's order. */
  open: readonly SplitShareRow[]
  everyonePaid: boolean
  /**
   * The split's cancel is sent. Until then, or when it failed, the page reads as before it, so the
   * requester can cancel again.
   */
  cancelled: boolean
}

export interface SplitPageSources {
  requests: readonly PaymentRequest[]
  deposits: readonly SipaDeposit[]
  rows: readonly Transaction[]
  methods: readonly PayMethod[]
  /** The Operations that publish each split version. */
  operations: readonly OperationRecord[]
}

function cancelSent(record: SplitRecord, operations: readonly OperationRecord[]): boolean {
  if (!record.cancelled) return false
  const op = record.operationId && operations.find((r) => r.operationId === record.operationId)
  return !op || (op.state !== "local" && op.state !== "failed")
}

const lower = (value: string) => value.toLowerCase()

function paidBy(
  request: PaymentRequest,
  { deposits, rows }: Pick<SplitPageSources, "deposits" | "rows">,
): Pick<SplitShareRow, "via" | "at"> & { from?: string } {
  const sipa = request.paidByDeposit?.sipaAddress
  if (sipa) {
    const deposit = deposits.find((d) => lower(d.sipaAddress) === lower(sipa))
    return {
      via: "wallet",
      at: deposit ? deposit.endTime ?? deposit.startTime : undefined,
      from: deposit?.fundingFromAddress,
    }
  }
  const receive =
    fulfillingReceive(request, rows) ??
    rows.find(
      (row) => row.action === "receive" && "requestId" in row && row.requestId === request.id,
    )
  if (!receive) return { via: "zkMoney" }
  return {
    via: "zkMoney",
    at: receive.timestamp,
    from: "from" in receive ? receive.from : undefined,
  }
}

/** Who paid an open place: the wallet that sent it, or the zk.money tag. */
function openPayer(via: SplitShareRow["via"], from: string | undefined): ShareWho {
  if (!from) return { open: true }
  if (via === "wallet") return { address: from }
  return /^0x[0-9a-f]+$/i.test(from) ? { address: from } : { tag: from.replace(/^@/, "") }
}

/** A request's status as its row reads it. */
const statusOf = (request: PaymentRequest): ShareStatus =>
  request.status === "fulfilled"
    ? request.paidOutside
      ? "paidOutside"
      : "paid"
    : request.claimedPaid
    ? "claimed"
    : request.status === "declined"
    ? "declined"
    : "owed"

/**
 * A plain request link's one row, read as a split's open place: who paid it and how, or the way its
 * payer says they paid, for the requester to confirm. A request sent to a contact names them.
 */
export function requestLinkRow(
  request: PaymentRequest,
  sources: Omit<SplitPageSources, "requests" | "operations">,
): SplitShareRow {
  const status = statusOf(request)
  const method = sources.methods.find((m) => m.id === request.claimedPaid?.method)
  const amount = BigInt(request.amountAtomic ?? "0")
  const base = { share: 0, amount, status, ...(method && { method }) }
  const who: ShareWho = request.contactTag ? { tag: request.contactTag } : { open: true }
  if (status !== "paid") return { ...base, who }
  const { from, ...how } = paidBy(request, sources)
  return { ...base, ...how, who: "open" in who ? openPayer(how.via, from) : who }
}

/** Who a share names, as its row's title: a contact's name or @tag, the name, or the short address. */
export function shareWhoTitle(who: ShareWho, contacts: readonly ContactRow[]): string {
  if ("tag" in who) return taggedPayerName(who.tag, contacts)
  if ("name" in who) return who.name
  return "address" in who ? shortL1Addr(who.address) : copy.someone
}

/** What of `owed` is paid, in percent to one decimal, as the split page's bar fills. */
export const paidPercent = (paid: bigint, owed: bigint): number =>
  owed > 0n ? Number((paid * 1000n) / owed) / 10 : 0

/** Split `record`'s page: each share's status as its request reads, and how it was paid. */
export function splitPageView(record: SplitRecord, sources: SplitPageSources): SplitPageView {
  const byShare = new Map(
    sources.requests.flatMap((r) =>
      r.split?.index === record.index ? [[r.split.share, r] as const] : [],
    ),
  )
  const cancelled = cancelSent(record, sources.operations)
  const rows = record.shares.map((share, i): SplitShareRow => {
    const request = byShare.get(i)
    const status = request ? statusOf(request) : share.state
    const claimed = request?.claimedPaid?.method
    const method = sources.methods.find((m) => m.id === claimed)
    const base = {
      share: i,
      amount: share.amountAtomic,
      status,
      ...(method && { method }),
      ...(request?.status === "pending" && !cancelled && { markable: true as const }),
    }
    if (status !== "paid" || !request) return { ...base, who: share.payer }
    const { from, ...how } = paidBy(request, sources)
    return { ...base, ...how, who: "open" in share.payer ? openPayer(how.via, from) : share.payer }
  })
  const isPaid = (row: SplitShareRow) => row.status === "paid" || row.status === "paidOutside"
  const paidRows = rows.filter(isPaid).sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))
  const unpaid = rows.filter((row) => !isPaid(row))
  const owing = unpaid.filter((row) => row.status === "claimed" || !("open" in row.who))
  const amounts = record.shares.map((s) => s.amountAtomic)
  return {
    count: rows.length,
    paidCount: paidRows.length,
    owed: amounts.reduce((sum, a) => sum + a, 0n),
    paid: paidRows.reduce((sum, row) => sum + row.amount, 0n),
    even: amounts.every((a) => a === amounts[0]),
    paidRows,
    owing: [
      ...owing.filter((row) => row.status === "claimed"),
      ...owing.filter((row) => row.status !== "claimed"),
    ],
    open: unpaid.filter((row) => !owing.includes(row)),
    everyonePaid: unpaid.length === 0,
    cancelled,
  }
}
