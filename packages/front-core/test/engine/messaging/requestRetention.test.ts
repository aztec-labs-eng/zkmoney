/**
 * What the requests store keeps of incoming requests: each sender's and the account's newest unpaid
 * ones within the approved budgets, none dropped before the history is at the chain head, the
 * once-a-session trim, and older builds' rows on upgrade. The store runs over memory, with its
 * payments and milestones held by the test.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { MAX_TAG_LENGTH } from "@obsidion/core/constants"
import {
  createRequests,
  incomingRequestTrim,
  type RequestPayments,
  type Requests,
  type StoredRequest,
} from "../../../src/engine/messaging/requests"
import { startRuntime } from "../../../src/engine/runtime/runtime"
import { sessions } from "../taskTable"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend, type MemoryBackend } from "../../../src/engine/store/memoryBackend"
import { encodeRecord } from "../../../src/engine/store/persistentStore"
import { memoryStore } from "../../../src/engine/store/store"
import type { TokenTransaction } from "../../../src/types/transactions"

/** The approved budgets, written out so that a change to them fails here. */
const SENDER = { count: 20, bytes: 16 * 1024 }
const ACCOUNT = { count: 500, bytes: 256 * 1024 }

const PREFIX = "acct/requests/"
const TOKEN = `0x${"aa".repeat(32)}`
const id = (n: number) => `0x${n.toString(16).padStart(64, "0")}`
const bytesOf = (text: string) => new TextEncoder().encode(text).length

const incoming = (n: number, over: Partial<StoredRequest> = {}): StoredRequest => ({
  id: id(n),
  contactTag: "mina",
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

/** A request from `tag` with every field at its wire cap, its note in three-byte characters. */
const large = (n: number, tag = "m".repeat(MAX_TAG_LENGTH)) =>
  incoming(n, {
    contactTag: tag,
    asset: "S".repeat(16),
    amountAtomic: ((1n << 128n) - 1n).toString(),
    tokenDecimals: 36,
    networkId: `0x${"c".repeat(64)}`,
    note: "中".repeat(113),
    expiresAt: 1_700_000_000_000,
  })

/** A request from `tag`. */
const from = (n: number, tag: string) => incoming(n, { contactTag: tag })

/** This account's send that paid request `n`. */
const paying = (n: number): TokenTransaction => ({
  id: `send-${n}`,
  action: "send",
  status: "success",
  timestamp: 0,
  txHash: `0x${n.toString(16).padStart(64, "e")}`,
  requestId: id(n),
  token: {
    address: TOKEN,
    name: "USDC",
    symbol: "USDC",
    decimals: 6,
    logo: "",
    amount: 1,
    price: 1,
  },
})

/** Writes `rows` straight into storage at `version`, as the build that saved them would have. */
function preload(backend: MemoryBackend, rows: StoredRequest[], version = "5") {
  for (const row of rows) backend.entries.set(`${PREFIX}${row.id}`, encodeRecord(row))
  backend.entries.set("acct/meta/requests", version)
}

/** The account's requests over `backend`, as a page load opens them. */
async function open(
  backend: MemoryBackend,
  {
    rows = [],
    failed = false,
    atHead = true,
  }: { rows?: TokenTransaction[]; failed?: boolean; atHead?: boolean } = {},
) {
  const payments = memoryStore<RequestPayments & { loaded: boolean; failed: boolean }>({
    rows,
    deposits: [],
    loaded: !failed,
    failed,
  })
  const head = memoryStore(atHead)
  const db = openDatabase(backend)
  const requests = createRequests({
    db,
    payments: payments.readonly,
    milestones: { reached: (m) => m === "historyAtHead" && head.get() },
  })
  await requests.ready
  return { requests, head, db, payments }
}

/** The incoming requests saved under `backend`, as the next load reads them. */
function saved(backend: MemoryBackend, tag?: string) {
  const rows = [...backend.entries]
    .filter(([key]) => key.startsWith(PREFIX))
    .map(([, raw]) => ({ raw, row: JSON.parse(raw) as StoredRequest }))
    .filter(({ row }) => row.direction === "incoming" && (!tag || row.contactTag === tag))
  return {
    ids: rows.map(({ row }) => row.id).sort(),
    count: rows.length,
    bytes: rows.reduce((sum, { raw }) => sum + bytesOf(raw), 0),
  }
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)

/** Saved requests from 26 senders, `each` apiece, then 10 that arrive from a late sender. */
async function fillAccount(
  backend: MemoryBackend,
  each: number,
  row: (n: number, tag: string) => StoredRequest,
) {
  const tags = range(0, 25).map((s) => `sender${s}`)
  preload(
    backend,
    tags.flatMap((tag, s) => range(1, each).map((i) => row(s * each + i, tag))),
  )
  const first = tags.length * each + 1
  const { requests } = await open(backend)
  for (const n of range(first, first + 9)) await requests.addIncoming([row(n, "late")])
}

describe("incoming request budgets", () => {
  it("keeps a sender's newest 20 unpaid requests, after a reload too", async () => {
    const backend = memoryBackend()
    const { requests } = await open(backend)
    for (const n of range(1, 25)) await requests.addIncoming([incoming(n)])

    expect(saved(backend).ids).toEqual(range(6, 25).map(id))
    const { requests: reloaded } = await open(backend)
    expect((await reloaded.all()).map((r) => r.id).sort()).toEqual(range(6, 25).map(id))
  })

  it("keeps a sender's newest requests within 16 KB", async () => {
    const backend = memoryBackend()
    const { requests } = await open(backend)
    for (const n of range(1, SENDER.count)) await requests.addIncoming([large(n)])

    const kept = saved(backend)
    const row = bytesOf(encodeRecord(large(SENDER.count)))
    expect(kept.count).toBeLessThan(SENDER.count)
    expect(kept.bytes).toBeLessThanOrEqual(SENDER.bytes)
    expect(kept.bytes).toBeGreaterThan(SENDER.bytes - row)
    expect(kept.ids).toEqual(range(SENDER.count - kept.count + 1, SENDER.count).map(id))
  })

  it("keeps an older request that fits where a newer one did not, and drops that one again when it arrives again", async () => {
    const backend = memoryBackend()
    // Older builds let a note run to 500 characters.
    const big = (n: number) => incoming(n, { note: "中".repeat(400) })
    const fit = Math.floor(SENDER.bytes / bytesOf(encodeRecord(big(2))))
    const gap = SENDER.bytes - fit * bytesOf(encodeRecord(big(2)))
    expect(bytesOf(encodeRecord(incoming(1)))).toBeLessThan(gap)
    preload(backend, [incoming(1), ...range(2, fit + 2).map(big)])
    const { requests } = await open(backend)

    expect(await requests.trimIncoming()).toBe(true)
    const kept = [1, ...range(3, fit + 2)].map(id)
    expect(saved(backend).ids).toEqual(kept)
    expect(await requests.addIncoming([big(2)])).toEqual([{ inserted: false, overBudget: true }])
    expect(saved(backend).ids).toEqual(kept)
  })

  it("keeps the account's newest 500 requests across senders", async () => {
    const backend = memoryBackend()
    await fillAccount(backend, 19, from)

    const kept = saved(backend)
    expect(kept.count).toBe(ACCOUNT.count)
    expect(kept.bytes).toBeLessThanOrEqual(ACCOUNT.bytes)
    expect(saved(backend, "late").count).toBe(10)
    expect(kept.ids).not.toContain(id(1))
  })

  it("keeps the account's newest requests within 256 KB across senders", async () => {
    const backend = memoryBackend()
    await fillAccount(backend, 15, large)

    const kept = saved(backend)
    expect(kept.count).toBeLessThan(ACCOUNT.count)
    expect(kept.bytes).toBeLessThanOrEqual(ACCOUNT.bytes)
    expect(kept.bytes).toBeGreaterThan(ACCOUNT.bytes - bytesOf(encodeRecord(large(1, "late"))))
    expect(saved(backend, "late").count).toBe(10)
    expect(kept.ids).not.toContain(id(1))
  })

  it("never counts or drops a paid request, the one arriving included", async () => {
    const backend = memoryBackend()
    const paid = range(1, SENDER.count)
    preload(
      backend,
      paid.map((n) => incoming(n)),
    )
    const { requests } = await open(backend, { rows: [0, ...paid].map(paying) })
    for (const n of range(SENDER.count + 1, 2 * SENDER.count))
      await requests.addIncoming([incoming(n)])

    expect(await requests.addIncoming([incoming(0)])).toEqual([{ inserted: true }])
    expect(await requests.addIncoming([incoming(2 * SENDER.count + 1)])).toEqual([
      { inserted: true },
    ])
    const kept = saved(backend).ids
    for (const n of [0, ...paid]) expect(kept).toContain(id(n))
    expect(kept).not.toContain(id(SENDER.count + 1))
    expect(kept).toHaveLength(2 * SENDER.count + 1)
  })

  it("refuses a re-delivered request older than every kept one, and drops nothing for it", async () => {
    const backend = memoryBackend()
    const { requests } = await open(backend)
    for (const n of range(2, SENDER.count + 1)) await requests.addIncoming([incoming(n)])
    const before = saved(backend).ids

    expect(await requests.addIncoming([incoming(1)])).toEqual([
      { inserted: false, overBudget: true },
    ])
    expect(await requests.addIncoming([incoming(2)])).toEqual([{ inserted: false }])
    expect(saved(backend).ids).toEqual(before)
  })

  it("counts declined requests, so a sender that declines its own stays within the budget", async () => {
    const backend = memoryBackend()
    const { requests } = await open(backend)
    for (const n of range(1, 25)) {
      await requests.addIncoming([incoming(n)])
      await requests.decline(id(n))
    }

    expect(saved(backend).ids).toEqual(range(6, 25).map(id))
  })

  it("drops nothing before the history reaches the chain head, and trims once it does", async () => {
    const backend = memoryBackend()
    const { requests, head } = await open(backend, { atHead: false })
    for (const n of range(1, 25)) {
      expect(await requests.addIncoming([incoming(n)])).toEqual([{ inserted: true }])
    }
    expect(await requests.trimIncoming()).toBe(false)
    expect(saved(backend).count).toBe(25)

    head.set(true)
    expect(await requests.trimIncoming()).toBe(true)
    expect(saved(backend).ids).toEqual(range(6, 25).map(id))
  })

  it("keeps a request and drops nothing while the payments can't be read", async () => {
    const backend = memoryBackend()
    preload(
      backend,
      range(1, SENDER.count).map((n) => incoming(n)),
    )
    const { requests } = await open(backend, { failed: true })

    expect(await requests.addIncoming([incoming(SENDER.count + 1)])).toEqual([{ inserted: true }])
    expect(saved(backend).count).toBe(SENDER.count + 1)
    await expect(requests.trimIncoming()).rejects.toThrow()
  })
})

describe("the once-a-session trim", () => {
  afterEach(() => void vi.useRealTimers())

  it("never drops a paid request, and keeps a sender's newest 20 unpaid ones", async () => {
    const backend = memoryBackend()
    preload(
      backend,
      range(1, 30).map((n) => incoming(n)),
    )
    const { requests } = await open(backend, { rows: range(1, 5).map(paying) })

    expect(await requests.trimIncoming()).toBe(true)
    expect(saved(backend).ids).toEqual([...range(1, 5), ...range(11, 30)].map(id))
  })

  it("judges a request saved while it waited by that request's payment", async () => {
    const backend = memoryBackend()
    preload(
      backend,
      range(2, SENDER.count + 1).map((n) => incoming(n)),
    )
    const { requests, db } = await open(backend, { rows: [paying(1)] })
    // Another write holds the queue while the save and then the trim read the payments.
    let release = () => {}
    const holding = db.write(() => new Promise<void>((resolve) => (release = resolve)))
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
    const added = requests.addIncoming([incoming(1)])
    await tick()
    const trimmed = requests.trimIncoming()
    await tick()
    release()
    await holding

    expect(await added).toEqual([{ inserted: true }])
    expect(await trimmed).toBe(true)
    expect(saved(backend).ids).toEqual(range(1, SENDER.count + 1).map(id))
  })

  it.each([
    { waits: "save", rows: SENDER.count, run: (r: Requests) => r.addIncoming([incoming(99)]) },
    { waits: "trim", rows: SENDER.count + 1, run: (r: Requests) => r.trimIncoming() },
  ])("judges by a payment that landed while the $waits waited to write", async ({ rows, run }) => {
    const backend = memoryBackend()
    preload(
      backend,
      range(1, rows).map((n) => incoming(n)),
    )
    const { requests, db, payments } = await open(backend)
    let release = () => {}
    const holding = db.write(() => new Promise<void>((resolve) => (release = resolve)))
    const done = run(requests)
    await new Promise((resolve) => setTimeout(resolve, 0))
    payments.set({ rows: [paying(1)], deposits: [], loaded: true, failed: false })
    release()
    await holding
    await done

    expect(saved(backend).ids).toContain(id(1))
  })

  it("tries again on its backoff while the history is not at head, then trims", async () => {
    const backend = memoryBackend()
    preload(
      backend,
      range(1, 25).map((n) => incoming(n)),
    )
    const { requests, head } = await open(backend, { atHead: false })
    vi.useFakeTimers()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    // The task's wait for the history runs out before the history is at head.
    const runtime = sessions(startRuntime, { after: async () => true, reached: () => head.get() })
    runtime.tasks.push(incomingRequestTrim(requests))
    runtime.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(saved(backend).count).toBe(25)

    head.set(true)
    await vi.advanceTimersByTimeAsync(4_900)
    expect(saved(backend).count).toBe(25)
    await vi.advanceTimersByTimeAsync(200)
    expect(saved(backend).ids).toEqual(range(6, 25).map(id))
    runtime.end()
  })
})

describe("requests store v4 migration", () => {
  it("strips a declined incoming request and keeps the rest as saved, and the trim then drops rows too large to keep", async () => {
    const backend = memoryBackend()
    // Older builds let a note run to 500 characters and a tag to 32.
    const longNote = "n".repeat(500)
    const rows: StoredRequest[] = [
      incoming(1, { amountAtomic: "9".repeat(60_000), networkId: "n".repeat(60_000) }),
      incoming(2, { contactTag: `${" ".repeat(100_000)}mina` }),
      incoming(3, { status: "declined" }),
      incoming(4),
      incoming(5, { direction: "outgoing", status: "declined" }),
      incoming(6, { note: longNote }),
      incoming(7, { note: longNote, status: "paid", payerApproved: true }),
      incoming(8, { contactTag: "t".repeat(32) }),
    ]
    preload(backend, rows, "3")

    const { requests } = await open(backend)
    expect((await requests.all()).map((r) => r.id).sort()).toEqual(range(1, 8).map(id))
    expect(await requests.get(id(3))).toEqual({
      id: id(3),
      contactTag: "mina",
      amountAtomic: "0",
      tokenDecimals: 6,
      asset: "USDC",
      direction: "incoming",
      status: "declined",
      createdAt: 1_003,
      kind: "contact",
    })
    for (const n of [4, 5, 6, 7, 8]) expect(await requests.get(id(n))).toEqual(rows[n - 1])

    expect(await requests.trimIncoming()).toBe(true)
    expect((await requests.all()).map((r) => r.id).sort()).toEqual(range(3, 8).map(id))
  })
})
