import {
  fulfillingReceive,
  type OperationRecord,
  type PayMethod,
  type PaymentRequest,
  type SipaDeposit,
  type SplitRecord,
  type Transaction,
} from "@obsidion/front-core/headless"

export type ShareWho = { tag: string } | { name: string } | { address: string } | { open: true }

export type ShareStatus = "paid" | "paidOutside" | "claimed" | "owed"

export interface SplitShareRow {
  share: number
  who: ShareWho
  amount: bigint
  status: ShareStatus
  via?: "zkMoney" | "wallet"
  at?: number
  method?: PayMethod
}

export interface SplitPageView {
  count: number
  paidCount: number
  owed: bigint
  paid: bigint
  even: boolean
  paidRows: readonly SplitShareRow[]
  owing: readonly SplitShareRow[]
  openAmounts: readonly bigint[]
  everyonePaid: boolean
  cancelled: boolean
}

export interface SplitPageSources {
  requests: readonly PaymentRequest[]
  deposits: readonly SipaDeposit[]
  rows: readonly Transaction[]
  methods: readonly PayMethod[]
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

function openPayer(via: SplitShareRow["via"], from: string | undefined): ShareWho {
  if (!from) return { open: true }
  if (via === "wallet") return { address: from }
  return /^0x[0-9a-f]+$/i.test(from) ? { address: from } : { tag: from.replace(/^@/, "") }
}

const statusOf = (request: PaymentRequest): ShareStatus =>
  request.status === "fulfilled"
    ? request.paidOutside
      ? "paidOutside"
      : "paid"
    : request.claimedPaid
    ? "claimed"
    : "owed"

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

export function splitPageView(record: SplitRecord, sources: SplitPageSources): SplitPageView {
  const byShare = new Map(
    sources.requests.flatMap((r) =>
      r.split?.index === record.index ? [[r.split.share, r] as const] : [],
    ),
  )
  const rows = record.shares.map((share, i): SplitShareRow => {
    const request = byShare.get(i)
    const status = request ? statusOf(request) : share.state
    const claimed = request?.claimedPaid?.method
    const method = sources.methods.find((m) => m.id === claimed)
    const base = { share: i, amount: share.amountAtomic, status, ...(method && { method }) }
    if (status !== "paid" || !request) return { ...base, who: share.payer }
    const { from, ...how } = paidBy(request, sources)
    return { ...base, ...how, who: "open" in share.payer ? openPayer(how.via, from) : share.payer }
  })
  const isPaid = (row: SplitShareRow) => row.status === "paid" || row.status === "paidOutside"
  const paidRows = rows.filter(isPaid).sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))
  const unpaid = rows.filter((row) => !isPaid(row))
  const owing = unpaid.filter((row) => row.status === "claimed" || !("open" in row.who))
  const open = unpaid.filter((row) => !owing.includes(row))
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
    openAmounts: open.map((row) => row.amount),
    everyonePaid: unpaid.length === 0,
    cancelled: cancelSent(record, sources.operations),
  }
}
