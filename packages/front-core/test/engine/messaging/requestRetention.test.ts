import { describe, expect, it } from "vitest"
import {
  createRequests,
  type RequestPayments,
  type StoredRequest,
} from "../../../src/engine/messaging/requests"
import { INCOMING_REQUEST_BUDGETS } from "../../../src/engine/messaging/requestRetention"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend, type MemoryBackend } from "../../../src/engine/store/memoryBackend"
import { encodeRecord } from "../../../src/engine/store/persistentStore"
import { memoryStore } from "../../../src/engine/store/store"
import type { Transaction } from "../../../src/types/transactions"

const TOKEN = `0x${"aa".repeat(32)}`
const { perSender } = INCOMING_REQUEST_BUDGETS
const id = (n: number) => `0x${n.toString(16).padStart(64, "0")}`

const incoming = (n: number, over: Partial<StoredRequest> = {}): StoredRequest => ({
  id: id(n),
  contactTag: "mina",
  amount: 1,
  asset: "USDC",
  direction: "incoming",
  status: "pending",
  createdAt: 1_000 + n,
  kind: "contact",
  tokenAddress: TOKEN,
  amountAtomic: "1000000",
  tokenDecimals: 6,
  networkId: "aztec-dev",
  note: "Lunch",
  ...over,
})

/** This account's send that paid request `n`. */
const paying = (n: number) =>
  ({
    id: `send-${n}`,
    action: "send",
    status: "success",
    timestamp: 0,
    txHash: `0x${n.toString(16).padStart(64, "e")}`,
    requestId: id(n),
  } as unknown as Transaction)

async function open(backend: MemoryBackend, rows: Transaction[] = []) {
  const payments = memoryStore<RequestPayments & { loaded: boolean; failed: boolean }>({
    rows,
    deposits: [],
    loaded: true,
    failed: false,
  })
  const requests = createRequests({ db: openDatabase(backend), payments: payments.readonly })
  await requests.ready
  await requests.all()
  return requests
}

const ids = async (requests: Awaited<ReturnType<typeof open>>) =>
  (await requests.all()).map((r) => r.id).sort()

describe("incoming request budgets", () => {
  it("never counts or drops a paid request, and drops a sender's oldest unpaid one past the budget", async () => {
    const backend = memoryBackend()
    const paid = Array.from({ length: perSender.count }, (_, i) => i + 1)
    const requests = await open(backend, paid.map(paying))
    for (const n of paid) await requests.add(incoming(n))
    const open1 = perSender.count + 1
    for (let n = open1; n < open1 + perSender.count; n++) {
      expect(await requests.addIncoming(incoming(n))).toEqual({ inserted: true })
    }

    expect(await requests.addIncoming(incoming(open1 + perSender.count))).toEqual({
      inserted: true,
    })
    const kept = await ids(requests)
    for (const n of paid) expect(kept).toContain(id(n))
    expect(kept).not.toContain(id(open1))
    expect(kept).toHaveLength(2 * perSender.count)
  })

  it("refuses a re-delivered request older than every kept one, and drops nothing for it", async () => {
    const requests = await open(memoryBackend())
    for (let n = 2; n <= perSender.count + 1; n++) await requests.addIncoming(incoming(n))
    const before = await ids(requests)

    expect(await requests.addIncoming(incoming(1))).toEqual({ inserted: false, overBudget: true })
    expect(await requests.addIncoming(incoming(2))).toEqual({ inserted: false })
    expect(await ids(requests)).toEqual(before)
  })
})

describe("requests store v4 migration", () => {
  it("drops an incoming request the wire caps refuse and strips a declined incoming one, leaving the rest", async () => {
    const backend = memoryBackend()
    const rows: StoredRequest[] = [
      incoming(1, { amountAtomic: "9".repeat(60_000), networkId: "n".repeat(60_000) }),
      incoming(2, { contactTag: `${" ".repeat(100_000)}mina` }),
      incoming(3, { status: "declined" }),
      incoming(4),
      incoming(5, { direction: "outgoing", status: "declined" }),
    ]
    for (const row of rows) backend.entries.set(`acct/requests/${row.id}`, encodeRecord(row))
    backend.entries.set("acct/meta/requests", "3")

    const requests = await open(backend)
    expect(await ids(requests)).toEqual([id(3), id(4), id(5)])
    expect(await requests.get(id(3))).toEqual({
      id: id(3),
      contactTag: "mina",
      amount: 0,
      asset: "USDC",
      direction: "incoming",
      status: "declined",
      createdAt: 1_003,
      kind: "contact",
    })
    expect(await requests.get(id(4))).toEqual(rows[3])
    expect(await requests.get(id(5))).toEqual(rows[4])
  })
})
