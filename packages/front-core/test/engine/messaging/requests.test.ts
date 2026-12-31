import { afterEach, describe, expect, it, vi } from "vitest"
import type { SipaDeposit } from "../../../src/engine/deposits/sipaDeposits"
import { REQUEST_STORAGE_KEY } from "../../../src/core/storages/storage-constants"
import { createTransfers } from "../../../src/engine/transfers/transfers"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend, type MemoryBackend } from "../../../src/engine/store/memoryBackend"
import { scannedRow } from "../../../src/engine/transfers/transferEvents"
import {
  createRequests,
  FUNDING_SKEW_MS,
  payersToApprove,
  payerApprovals,
  requestTransition,
  resolveRequests,
  type RequestEvent,
  type RequestPayments,
  type RequestStatus,
  type StoredRequest,
} from "../../../src/engine/messaging/requests"
import { startRuntime } from "../../../src/engine/runtime/runtime"
import { memoryStore, derived } from "../../../src/engine/store/store"
import type { TokenTransaction, Transaction } from "../../../src/types/transactions"
import { sessions } from "../taskTable"

const TOKEN = "0x" + "aa".repeat(32)
const TX = "0x" + "ab".repeat(32)
const REQ = "0x" + "0c".repeat(32)
const SIPA = "0xabcdef0123456789abcdef0123456789abcdef01"
const OTHER_SIPA = "0x1234567890abcdef1234567890abcdef12345678"
/** One Ethereum transaction that swept two deposit addresses. */
const BATCH = "0xbatch"

const request = (over: Partial<StoredRequest> = {}): StoredRequest => ({
  id: REQ,
  contactTag: "alice",
  asset: "DAI",
  direction: "outgoing",
  status: "pending",
  createdAt: 0,
  kind: "contact",
  amountAtomic: "1000000",
  tokenDecimals: 6,
  tokenAddress: TOKEN,
  ...over,
})

const receive = (over: Partial<TokenTransaction> = {}): TokenTransaction => ({
  id: TX,
  action: "receive",
  status: "success",
  timestamp: 0,
  txHash: TX,
  from: "alice",
  senderL2Address: "0xalice",
  requestId: REQ,
  amountAtomic: 1_000_000n,
  token: { address: TOKEN, name: "DAI", symbol: "DAI", decimals: 6, logo: "" },
  ...over,
})

const deposit = (over: Partial<SipaDeposit> = {}) =>
  ({
    sipaAddress: SIPA,
    phase: "claimed",
    amountAtomic: "1000000",
    netAmount: "1000000",
    sweepTxHash: "0xclaim",
    ...over,
  } as SipaDeposit)

const resolve = (
  requests: StoredRequest[],
  rows: Transaction[] = [],
  deposits: SipaDeposit[] = [],
) => Object.fromEntries(resolveRequests(requests, { rows, deposits }).map((r) => [r.id, r]))

const NO_PAYMENTS: RequestPayments = { rows: [], deposits: [] }

/** The store over `backend`, once its requests have loaded. */
async function open(backend: MemoryBackend = memoryBackend()) {
  const payments = memoryStore({ ...NO_PAYMENTS, loaded: true, failed: false })
  const requests = createRequests({
    milestones: { reached: () => true },
    db: openDatabase(backend),
    payments: payments.readonly,
    legacy: openDatabase(backend),
  })
  await requests.ready
  await new Promise((resolve) => setTimeout(resolve, 0))
  return { requests, payments }
}

describe("requests store", () => {
  it("imports the legacy blob once: a paid row stays paid, a missing kind is a contact's", async () => {
    const backend = memoryBackend()
    const legacy = [
      { ...request({ id: "a" }), status: "fulfilled", fulfillmentTxHash: TX, kind: undefined },
      request({ id: "b", status: "declined" }),
      { ...request({ id: "a" }), amountAtomic: "9000000" },
    ]
    backend.entries.set(REQUEST_STORAGE_KEY, JSON.stringify({ requests: legacy }))
    const { requests } = await open(backend)
    expect(await requests.get("a")).toEqual({
      ...request({ id: "a" }),
      kind: "contact",
      status: "paid",
      fulfillmentTxHash: TX,
      payerApproved: true,
    })
    expect((await requests.get("b"))?.status).toBe("declined")
    backend.entries.set(REQUEST_STORAGE_KEY, JSON.stringify({ requests: [request({ id: "c" })] }))
    expect((await open(backend)).requests.view.get().map((r) => r.id)).toEqual(["a", "b"])
  })

  it("flags the amountless Receive codes listed under the legacy key, once", async () => {
    const backend = memoryBackend()
    backend.entries.set("acct/meta/requests", "1")
    for (const id of ["0xCODE", "other"]) {
      backend.entries.set(`acct/requests/${id}`, JSON.stringify(request({ id })))
    }
    backend.entries.set("webwallet.receiveCode.unlisted", JSON.stringify(["0xCODE"]))
    const { requests } = await open(backend)
    expect((await requests.get("0xCODE"))?.unlisted).toBe(true)
    expect((await requests.get("other"))?.unlisted).toBeUndefined()
    backend.entries.set("webwallet.receiveCode.unlisted", JSON.stringify(["other"]))
    const again = (await open(backend)).requests
    expect((await again.get("other"))?.unlisted).toBeUndefined()
  })

  it("keeps a version 4 store's amounts in base units only, recovering or scaling where it must", async () => {
    const backend = memoryBackend()
    backend.entries.set("acct/meta/requests", "4")
    const { amountAtomic: _, tokenDecimals: __, ...bare } = request()
    const saved = {
      both: { ...request({ id: "both" }), amount: 1 },
      dollars: { ...bare, id: "dollars", amount: 12.5 },
      decimals: { ...bare, id: "decimals", amount: 12.5, tokenDecimals: 6 },
      unscaled: { ...bare, id: "unscaled", amount: 12.5, amountAtomic: "12500000" },
      unmatched: { ...bare, id: "unmatched", amount: 1, amountAtomic: "7" },
      tiny: { ...bare, id: "tiny", amount: 1e-7 },
    }
    for (const [id, row] of Object.entries(saved))
      backend.entries.set(`acct/requests/${id}`, JSON.stringify(row))
    const { requests } = await open(backend)
    expect(await requests.get("both")).toEqual(request({ id: "both" }))
    expect(await requests.get("dollars")).toEqual({
      ...bare,
      id: "dollars",
      amountAtomic: "12500000000000000000",
      tokenDecimals: 18,
    })
    expect(await requests.get("decimals")).toEqual(
      request({ id: "decimals", amountAtomic: "12500000", tokenDecimals: 6 }),
    )
    expect(await requests.get("unscaled")).toEqual(
      request({ id: "unscaled", amountAtomic: "12500000", tokenDecimals: 6 }),
    )
    expect(await requests.get("unmatched")).toEqual({
      ...bare,
      id: "unmatched",
      amountAtomic: "7",
      tokenDecimals: 18,
    })
    expect((await requests.get("tiny"))?.amountAtomic).toBe("100000000000")
  })

  it("moves a request only from pending, and reminds only an outgoing one", async () => {
    const { requests } = await open()
    await requests.add(request({ id: "out" }))
    await requests.add(request({ id: "in", direction: "incoming" }))
    expect(await requests.addIfAbsent(request({ id: "out" }))).toEqual({ inserted: false })
    expect(await requests.markReminded("in", 5)).toEqual({ applied: false })
    expect(await requests.markReminded("out", 5)).toEqual({ applied: true })
    expect(await requests.decline("in")).toEqual({ applied: true })
    expect(await requests.cancel("in", 0)).toEqual({ applied: false })
    expect(await requests.cancel("missing", 0)).toEqual({ applied: false })
    expect((await requests.get("out"))?.remindedAt).toBe(5)
    await requests.remove("out")
    expect(requests.view.get().map((r) => r.id)).toEqual(["in"])
  })
})

describe("a request's short link", () => {
  it("records a request's short link", async () => {
    const { requests } = await open()
    await requests.add(request({ id: "open" }))
    expect(await requests.setShortLink("open", "https://zk.money/r#seed")).toEqual({
      applied: true,
    })
    expect(await requests.setShortLink("nope", "https://zk.money/r#seed")).toEqual({
      applied: false,
    })
    expect((await requests.get("open"))?.shortLink).toBe("https://zk.money/r#seed")
  })

  it("records it whatever the request reads", () => {
    const event = { type: "shortLink", shortLink: "https://zk.money/r#seed" } as const
    for (const status of ["pending", "declined", "cancelled", "paid"] as const) {
      const resolved = status === "paid" ? "fulfilled" : status
      expect(requestTransition(request({ status }), event, resolved)?.shortLink).toBe(
        event.shortLink,
      )
    }
  })
})

describe("requestTransition", () => {
  /** Each stored status with what it can resolve to. */
  const STATES: [StoredRequest["status"], RequestStatus][] = [
    ["pending", "pending"],
    ["pending", "fulfilled"],
    ["declined", "declined"],
    ["declined", "fulfilled"],
    ["cancelled", "cancelled"],
    ["cancelled", "fulfilled"],
    ["paid", "fulfilled"],
  ]
  const EVENTS: RequestEvent[] = [
    { type: "decline" },
    { type: "cancel", at: 7 },
    { type: "remind", at: 7 },
  ]
  const moved = { decline: "declined", cancel: "cancelled", remind: "pending" }

  it("moves a request only while it reads pending, stamps a cancel, and reminds only an outgoing one", () => {
    for (const direction of ["outgoing", "incoming"] as const) {
      for (const [status, resolved] of STATES) {
        for (const event of EVENTS) {
          const next = requestTransition(request({ direction, status }), event, resolved)
          const applies =
            resolved === "pending" && (event.type !== "remind" || direction === "outgoing")
          expect(next?.status, `${direction} ${status}/${resolved} ${event.type}`).toBe(
            applies ? moved[event.type] : undefined,
          )
          if (applies && event.type === "remind") expect(next?.remindedAt).toBe(7)
          if (applies && event.type === "cancel") expect(next?.cancelledAt).toBe(7)
        }
      }
    }
  })

  it("records a payer's approval once, only on a request that reads paid", () => {
    const approved = { type: "payerApproved" } as const
    for (const [status, resolved] of STATES) {
      const next = requestTransition(request({ status }), approved, resolved)
      expect(next?.payerApproved, `${status}/${resolved}`).toBe(
        resolved === "fulfilled" ? true : undefined,
      )
      if (next) expect(requestTransition(next, approved, resolved)).toBeUndefined()
    }
  })

  it("closes only a pending incoming request when its requester cancels it", () => {
    const cancelled = { type: "cancelReceived" } as const
    const incoming = request({ direction: "incoming" })
    for (const [status, resolved] of STATES) {
      const next = requestTransition({ ...incoming, status }, cancelled, resolved)
      expect(next?.status, `${status}/${resolved}`).toBe(
        resolved === "pending" ? "cancelled" : undefined,
      )
    }
    expect(
      requestTransition(request({ direction: "outgoing" }), cancelled, "pending"),
    ).toBeUndefined()
  })

  it("records a reminder only on a pending incoming request, sent after it and any earlier one", () => {
    const reminder = (at: number) =>
      ({ type: "reminderReceived", from: "alice", sentAt: at, now: 100 } as const)
    const incoming = request({ direction: "incoming", contactTag: "alice", createdAt: 10 })
    for (const [status, resolved] of STATES) {
      const next = requestTransition({ ...incoming, status }, reminder(20), resolved)
      expect(next?.remindedAt, `${status}/${resolved}`).toBe(
        resolved === "pending" ? 20 : undefined,
      )
    }
    expect(requestTransition(request({ createdAt: 10 }), reminder(20), "pending")).toBeUndefined()
    expect(requestTransition(incoming, reminder(10), "pending")).toBeUndefined()
    const reminded = { ...incoming, remindedAt: 20 }
    expect(requestTransition(reminded, reminder(20), "pending")).toBeUndefined()
    expect(requestTransition(reminded, reminder(30), "pending")?.remindedAt).toBe(30)
    expect(
      requestTransition(incoming, { ...reminder(20), from: "mallory" }, "pending"),
    ).toBeUndefined()
  })

  it("records no reminder for a replay of the request, though the device's clock was behind when it came", () => {
    const reminder = (sentAt: number, now: number) =>
      ({ type: "reminderReceived", from: "Alice", sentAt, now } as const)
    // Sent at 50 by the requester's time, and saved at 10, the device's time then.
    const incoming = request({
      direction: "incoming",
      contactTag: "alice",
      createdAt: 10,
      sentAt: 50,
    })
    expect(requestTransition(incoming, reminder(50, 100), "pending")).toBeUndefined()
    const reminded = requestTransition(incoming, reminder(70, 60), "pending")
    expect(reminded).toMatchObject({ remindedAt: 60, sentAt: 70 })
    expect(requestTransition(reminded!, reminder(70, 200), "pending")).toBeUndefined()
  })

  it("lists an unlisted request once, only while it reads pending", () => {
    const list = { type: "list" } as const
    for (const [status, resolved] of STATES) {
      const next = requestTransition(request({ status, unlisted: true }), list, resolved)
      expect(next?.unlisted, `${status}/${resolved}`).toBe(
        resolved === "pending" ? false : undefined,
      )
      if (next) expect(requestTransition(next, list, resolved)).toBeUndefined()
    }
  })

  it("changes only a pending outgoing split share for a payment made another way", () => {
    const share = request({ split: { index: 0, share: 1 }, kind: "link", contactTag: "" })
    const events: RequestEvent[] = [
      { type: "paidOutside" },
      { type: "claimPaid", method: 2, at: 9 },
      { type: "depositAddress", sipaAddress: SIPA },
    ]
    for (const event of events) {
      expect(requestTransition(share, event, "pending"), event.type).toBeDefined()
      expect(requestTransition(share, event, "fulfilled"), event.type).toBeUndefined()
      expect(
        requestTransition({ ...share, direction: "incoming" }, event, "pending"),
      ).toBeUndefined()
    }
    const claimed = requestTransition(share, events[1]!, "pending")!
    expect(claimed.claimedPaid).toEqual({ method: 2, at: 9 })
    expect(resolve([claimed])[REQ]?.status).toBe("pending")
    expect(requestTransition(claimed, { type: "claimPaid", method: 3, at: 10 }, "pending")).toBe(
      undefined,
    )
    const shown = requestTransition(share, events[2]!, "pending")!
    expect(shown.sipaAddress).toBe(SIPA)
    expect(
      requestTransition(
        shown,
        { type: "depositAddress", sipaAddress: SIPA.toUpperCase() },
        "pending",
      ),
    ).toBeUndefined()
  })

  it("keeps a plain request unpaid on its payer's claim until its requester confirms, and gives a shown address only to a split share", () => {
    const link = request({ kind: "link", contactTag: "" })
    const confirm = { type: "paidOutside" } as const
    const claim = { type: "claimPaid", method: 2, at: 9 } as const
    for (const event of [confirm, claim]) {
      expect(requestTransition(link, event, "pending"), event.type).toBeDefined()
      expect(requestTransition(request(), event, "pending"), event.type).toBeDefined()
      expect(requestTransition({ ...link, unlisted: true }, event, "pending")).toBeUndefined()
      expect(requestTransition({ ...link, direction: "incoming" }, event, "pending")).toBe(
        undefined,
      )
      expect(requestTransition(link, event, "fulfilled"), event.type).toBeUndefined()
      expect(requestTransition({ ...link, status: "cancelled" }, event, "cancelled")).toBe(
        undefined,
      )
    }
    expect(requestTransition(link, confirm, "pending")?.paidOutside).toBe(true)
    const claimed = requestTransition(link, claim, "pending")!
    expect(claimed.claimedPaid).toEqual({ method: 2, at: 9 })
    expect(resolve([claimed])[REQ]?.status).toBe("pending")
    expect(resolve([requestTransition(claimed, confirm, "pending")!])[REQ]).toMatchObject({
      status: "fulfilled",
      fulfillmentTxHash: undefined,
    })
    expect(requestTransition(claimed, claim, "pending")).toBeUndefined()
    expect(
      requestTransition(link, { type: "depositAddress", sipaAddress: SIPA }, "pending"),
    ).toBeUndefined()
  })
})

describe("a payment racing a cancel", () => {
  it("settles when its first read fails, though it never loaded", async () => {
    const backend = memoryBackend()
    backend.failing.reads = true
    const payments = memoryStore({ ...NO_PAYMENTS, loaded: true, failed: false })
    const requests = createRequests({
      milestones: { reached: () => true },
      db: openDatabase(backend),
      payments: payments.readonly,
      legacy: openDatabase(backend),
    })
    expect(requests.settled.get()).toBe(false)
    await expect(requests.ready).rejects.toThrow()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(requests.settled.get()).toBe(true)
    expect(requests.loaded.get()).toBe(false)
  })

  it("reads no status until the payments load, so a cancel never undoes an unread payment", async () => {
    const { requests, payments } = await open()
    await requests.add(request())
    payments.set({ ...NO_PAYMENTS, loaded: false, failed: false })
    expect(requests.loaded.get()).toBe(false)
    const cancel = requests.cancel(REQ)
    const all = requests.all()
    await new Promise((resolve) => setTimeout(resolve, 0))
    payments.set({ rows: [receive()], deposits: [], loaded: true, failed: false })
    expect(await cancel).toEqual({ applied: false })
    expect((await all).map((r) => r.status)).toEqual(["fulfilled"])
    expect(requests.loaded.get()).toBe(true)
  })

  it("settles only once the payments are read too", async () => {
    const { requests, payments } = await open()
    expect(requests.settled.get()).toBe(true)
    payments.set({ ...NO_PAYMENTS, loaded: false, failed: false })
    expect(requests.settled.get()).toBe(false)
    payments.set({ ...NO_PAYMENTS, loaded: false, failed: true })
    expect(requests.settled.get()).toBe(true)
  })

  it("rejects a read while a payment source failed", async () => {
    const { requests, payments } = await open()
    payments.set({ ...NO_PAYMENTS, loaded: false, failed: true })
    await expect(requests.all()).rejects.toThrow()
    expect(requests.loaded.get()).toBe(false)
  })

  it("keeps a request paid whether the cancel lands before the payment or after it", async () => {
    const { requests, payments } = await open()
    await requests.add(request())
    await requests.add(request({ id: "late" }))
    expect(await requests.cancel(REQ)).toEqual({ applied: true })
    payments.set({
      rows: [receive(), receive({ id: "b", txHash: "0xb", requestId: "late" })],
      deposits: [],
      loaded: true,
      failed: false,
    })
    const view = Object.fromEntries(requests.view.get().map((r) => [r.id, r]))
    expect(view[REQ]).toMatchObject({ status: "fulfilled", fulfillmentTxHash: TX })
    expect(view.late.status).toBe("fulfilled")
    for (const id of [REQ, "late"]) {
      expect(await requests.cancel(id)).toEqual({ applied: false })
      expect(await requests.decline(id)).toEqual({ applied: false })
      expect(await requests.markReminded(id, 1)).toEqual({ applied: false })
    }
    expect((await requests.get("late"))?.status).toBe("pending")
  })
})

describe("resolveRequests", () => {
  it("reads an outgoing request paid by a receive carrying its id, from its contact", () => {
    expect(resolve([request()], [receive({ requestId: REQ.toUpperCase() })])[REQ]).toMatchObject({
      status: "fulfilled",
      fulfillmentTxHash: TX,
    })
    expect(resolve([request()], [receive({ from: "mallory" })])[REQ].status).toBe("pending")
    expect(resolve([request({ contactTag: "" })], [receive({ from: "x" })])[REQ].status).toBe(
      "fulfilled",
    )
  })

  it("reads a split share that names a contact paid by any account, its contact first", () => {
    const share = request({ split: { index: 0, share: 0 } })
    const other = receive({ id: "0xo", txHash: "0xo", from: "mallory" })
    expect(resolve([share], [other])[REQ]).toMatchObject({
      status: "fulfilled",
      fulfillmentTxHash: "0xo",
      paidByOther: true,
    })
    const both = resolve([share], [other, receive()])[REQ]
    expect(both.fulfillmentTxHash).toBe(TX)
    expect(both.paidByOther).toBeUndefined()
    expect(resolve([share], [{ ...other, amountAtomic: 1n }])[REQ].status).toBe("pending")
  })

  it("needs the token and the whole amount, and a receive the network kept", () => {
    expect(resolve([request()], [receive({ amountAtomic: 999_999n })])[REQ].status).toBe("pending")
    const other = { ...receive().token, address: "0x" + "bb".repeat(32) }
    expect(resolve([request()], [receive({ token: other })])[REQ].status).toBe("pending")
    expect(resolve([request()], [receive({ status: "failed" })])[REQ].status).toBe("pending")
    expect(resolve([request()], [receive({ requestId: undefined })])[REQ].status).toBe("pending")
  })

  it("leaves a request whose amount doesn't parse unpaid, and still reads the others", () => {
    const OTHER = "0x" + "0d".repeat(32)
    const PAID = "0x" + "cd".repeat(32)
    const read = resolve(
      [request({ amountAtomic: "1.5" }), request({ id: OTHER })],
      [receive(), receive({ id: PAID, txHash: PAID, requestId: OTHER })],
    )
    expect(read[REQ].status).toBe("pending")
    expect(read[OTHER]).toMatchObject({ status: "fulfilled", fulfillmentTxHash: PAID })
  })

  it("reads a cancelled or declined outgoing request paid once a payment reaches it", () => {
    for (const status of ["cancelled", "declined"] as const) {
      expect(resolve([request({ status })], [receive()])[REQ].status).toBe("fulfilled")
      expect(resolve([request({ status })])[REQ].status).toBe(status)
    }
  })

  it("reads an incoming request paid while a send carrying its id has not failed", () => {
    const send = receive({ action: "send", status: "pending", txHash: "" })
    const incoming = request({ direction: "incoming", status: "declined" })
    expect(resolve([incoming], [send])[REQ]).toMatchObject({ status: "fulfilled" })
    expect(resolve([incoming], [send])[REQ].fulfillmentTxHash).toBeUndefined()
    expect(resolve([incoming], [{ ...send, status: "failed" }])[REQ].status).toBe("declined")
  })

  it("pays one link per claimed deposit: the live one, else the newest cancelled", () => {
    const link = (id: string, status: StoredRequest["status"], createdAt: number) =>
      request({ id, status, createdAt, kind: "link", contactTag: "", sipaAddress: SIPA })
    const live = resolve(
      [link("old", "cancelled", 1), link("live", "pending", 0), link("older", "cancelled", 0)],
      [],
      [deposit()],
    )
    expect([live.live.status, live.old.status, live.older.status]).toEqual([
      "fulfilled",
      "cancelled",
      "cancelled",
    ])
    expect(live.live.fulfillmentTxHash).toBe("0xclaim")
    const none = resolve([link("a", "cancelled", 0), link("b", "cancelled", 1)], [], [deposit()])
    expect([none.a.status, none.b.status]).toEqual(["cancelled", "fulfilled"])
  })

  it("reads a split share paid another way paid, and leaves its address's deposit to the next share", () => {
    const share = (id: string, over: Partial<StoredRequest> = {}) =>
      request({
        id,
        kind: "link",
        contactTag: "",
        sipaAddress: SIPA,
        split: { index: 0, share: 0 },
        ...over,
      })
    const read = resolve(
      [share("confirmed", { paidOutside: true }), share("open")],
      [],
      [deposit()],
    )
    expect(read.confirmed).toMatchObject({ status: "fulfilled", fulfillmentTxHash: undefined })
    expect(read.confirmed.paidByDeposit).toBeUndefined()
    expect(read.open).toMatchObject({ status: "fulfilled", fulfillmentTxHash: "0xclaim" })
  })

  describe("a code edited at its address", () => {
    const link = (id: string, status: StoredRequest["status"], createdAt: number, amount = 1) =>
      request({
        id,
        status,
        createdAt,
        kind: "link",
        contactTag: "",
        sipaAddress: SIPA,
        amountAtomic: String(amount * 1_000_000),
      })

    it("keeps a deposit on the request it paid while the edit's replacement is minted", () => {
      const funded = deposit({ startTime: 10_000 })
      const later = 10_000 + FUNDING_SKEW_MS + 1
      const inFlight = resolve([link("a", "pending", 0), link("b", "pending", later)], [], [funded])
      expect([inFlight.a.status, inFlight.b.status]).toEqual(["fulfilled", "pending"])
      const replaced = resolve(
        [link("a", "cancelled", 0), link("b", "pending", later)],
        [],
        [funded],
      )
      expect([replaced.a.status, replaced.b.status]).toEqual(["fulfilled", "pending"])
      const swept = deposit({
        phase: "sweeping",
        sweepTxHash: undefined,
        sweeps: [{ inboxIndex: "1", sweepTxHash: "0xs", netAmount: "1000000", settledAt: 10_000 }],
      })
      const past = resolve([link("a", "cancelled", 0), link("b", "pending", later)], [], [swept])
      expect([past.a.status, past.b.status]).toEqual(["fulfilled", "pending"])
    })

    it("keeps a deposit on the request it paid when the replacement is minted within the skew", () => {
      const funded = deposit({ startTime: 10_000 })
      const inFlight = resolve(
        [link("a", "pending", 0), link("b", "pending", 10_001)],
        [],
        [funded],
      )
      expect([inFlight.a.status, inFlight.b.status]).toEqual(["fulfilled", "pending"])
    })

    it("pays a replaced request that was unpaid when funded, and the live one it covers", () => {
      const stored = [link("a", "cancelled", 0), link("b", "pending", 5_000, 2)]
      const small = resolve(stored, [], [deposit({ startTime: 10_000 })])
      expect([small.a.status, small.b.status]).toEqual(["fulfilled", "pending"])
      const whole = resolve(stored, [], [deposit({ startTime: 10_000, netAmount: "2000000" })])
      expect([whole.a.status, whole.b.status]).toEqual(["cancelled", "fulfilled"])
    })

    it("pays a request minted after the funding when no earlier one fits", () => {
      const skewed = resolve([link("a", "pending", 60 * 60_000)], [], [deposit({ startTime: 0 })])
      expect(skewed.a.status).toBe("fulfilled")
    })
  })

  it("lets a past sweep pay only a request for the token it credited", () => {
    const link = request({ kind: "link", contactTag: "", sipaAddress: SIPA })
    const sweep = (l2Token: string) =>
      deposit({
        phase: "sweeping",
        sweepTxHash: undefined,
        sweeps: [{ inboxIndex: "1", sweepTxHash: "0xs", netAmount: "1000000", l2Token }],
      })
    expect(resolve([link], [], [sweep("0x" + "bb".repeat(32))])[REQ].status).toBe("pending")
    expect(resolve([link], [], [sweep(TOKEN.toUpperCase())])[REQ].status).toBe("fulfilled")
  })

  it("counts a deposit's payment once, and only once it is claimed and covers the amount", () => {
    const link = request({ kind: "link", contactTag: "", sipaAddress: SIPA.toUpperCase() })
    expect(resolve([link], [], [deposit({ phase: "sweeping" })])[REQ].status).toBe("pending")
    expect(resolve([link], [], [deposit({ netAmount: "1" })])[REQ].status).toBe("pending")
    const twice = resolve([link, { ...link, id: "b" }], [], [deposit(), deposit()])
    expect([twice[REQ].status, twice.b.status]).toEqual(["fulfilled", "pending"])
    const paid = resolve(
      [link, { ...link, id: "b" }],
      [receive({ txHash: "0xclaim" })],
      [deposit()],
    )
    expect(paid.b.status).toBe("pending")
  })

  it("pays each link from its own address when one transaction sweeps both", () => {
    const links = [
      request({ id: "a", kind: "link", contactTag: "", sipaAddress: SIPA }),
      request({ id: "b", kind: "link", contactTag: "", sipaAddress: OTHER_SIPA }),
    ]
    const batch = [
      deposit({ inboxIndex: "6", sweepTxHash: BATCH }),
      deposit({ sipaAddress: OTHER_SIPA, inboxIndex: "7", sweepTxHash: BATCH }),
    ]
    for (const deposits of [batch, [...batch].reverse()]) {
      const read = resolve(links, [], deposits)
      expect(read.a).toMatchObject({
        status: "fulfilled",
        fulfillmentTxHash: BATCH,
        paidByDeposit: { sipaAddress: SIPA, inboxIndex: "6" },
      })
      expect(read.b).toMatchObject({
        status: "fulfilled",
        fulfillmentTxHash: BATCH,
        paidByDeposit: { sipaAddress: OTHER_SIPA, inboxIndex: "7" },
      })
    }
  })
})

describe("a request paid before payments were read from the chain", () => {
  async function migrated(rows: object[]) {
    const backend = memoryBackend()
    backend.entries.set(REQUEST_STORAGE_KEY, JSON.stringify({ requests: rows }))
    const { requests } = await open(backend)
    return Promise.all(requests.view.get().map(async (r) => (await requests.get(r.id))!))
  }

  it("stays paid with its payment on chain, under the hash the chain holds", async () => {
    const stored = await migrated([{ ...request(), status: "fulfilled", fulfillmentTxHash: TX }])
    expect(resolve(stored, [receive()])[REQ]).toMatchObject({
      status: "fulfilled",
      fulfillmentTxHash: TX,
    })
  })

  it("stays paid with no payment left to read, and is never asked for again", async () => {
    const stored = await migrated([
      { ...request(), status: "fulfilled" },
      { ...request({ id: "owed", direction: "incoming" }), status: "fulfilled" },
    ])
    const resolved = resolve(stored)
    expect([resolved[REQ].status, resolved.owed.status]).toEqual(["fulfilled", "fulfilled"])
    const { requests } = await open()
    for (const row of stored) await requests.add(row)
    expect(await requests.cancel(REQ)).toEqual({ applied: false })
    expect(await requests.markReminded(REQ, 1)).toEqual({ applied: false })
  })

  it("keeps a link paid when its address is funded again", () => {
    const link = request({ kind: "link", contactTag: "", sipaAddress: SIPA })
    const sweep = { inboxIndex: "1", sweepTxHash: "0xsweep", netAmount: "1000000" } as const
    expect(
      resolve([link], [], [deposit({ sweepTxHash: "0xsweep", sweeps: [sweep] })])[REQ],
    ).toMatchObject({
      status: "fulfilled",
      fulfillmentTxHash: "0xsweep",
    })
    const fundedAgain = deposit({ phase: "sweeping", sweepTxHash: undefined, sweeps: [sweep] })
    expect(resolve([link], [], [fundedAgain])[REQ]).toMatchObject({
      status: "fulfilled",
      fulfillmentTxHash: "0xsweep",
    })
  })

  it("keeps a paid link paid, and its deposit pays no other request", async () => {
    const link = { ...request({ kind: "link", contactTag: "", sipaAddress: SIPA }) }
    const stored = await migrated([
      { ...link, status: "fulfilled", fulfillmentTxHash: "0xclaim" },
      { ...link, id: "next", createdAt: 5 },
    ])
    const resolved = resolve(stored, [], [deposit()])
    expect([resolved[REQ].status, resolved.next.status]).toEqual(["fulfilled", "pending"])
  })

  it("keeps its deposit once the address is funded again: the new payment pays the next request", async () => {
    const link = { ...request({ kind: "link", contactTag: "", sipaAddress: SIPA }) }
    const stored = await migrated([
      { ...link, status: "fulfilled", fulfillmentTxHash: "0xclaim" },
      { ...link, id: "next", createdAt: 5 },
      { ...link, id: "later", createdAt: 6, status: "cancelled" },
    ])
    const sweeps = [
      { inboxIndex: "1", sweepTxHash: "0xsweep", netAmount: "1000000" },
      { inboxIndex: "2", sweepTxHash: "0xsweep2", netAmount: "1000000" },
    ]
    const fundedAgain = deposit({ sweepTxHash: "0xsweep2", sweeps })
    const resolved = resolve(stored, [], [fundedAgain])
    expect(resolved.next).toMatchObject({ status: "fulfilled", fulfillmentTxHash: "0xsweep2" })
    expect(resolved.later.status).toBe("cancelled")
  })

  it("keeps the deposit at its own address when one transaction swept another link's too", async () => {
    const link = (id: string, sipaAddress: string) =>
      request({ id, kind: "link", contactTag: "", sipaAddress })
    const stored = await migrated([
      { ...link("a", SIPA), status: "fulfilled", fulfillmentTxHash: BATCH },
      link("b", OTHER_SIPA),
    ])
    const batch = [
      deposit({ inboxIndex: "6", sweepTxHash: BATCH }),
      deposit({ sipaAddress: OTHER_SIPA, inboxIndex: "7", sweepTxHash: BATCH }),
    ]
    for (const deposits of [batch, [...batch].reverse()]) {
      const resolved = resolve(stored, [], deposits)
      expect(resolved.a.paidByDeposit).toEqual({ sipaAddress: SIPA, inboxIndex: "6" })
      expect(resolved.b).toMatchObject({
        status: "fulfilled",
        paidByDeposit: { sipaAddress: OTHER_SIPA, inboxIndex: "7" },
      })
    }
  })
})

describe("payersToApprove", () => {
  const payers = (requests: StoredRequest[], rows: Transaction[]) =>
    payersToApprove(resolveRequests(requests, { rows, deposits: [] }), rows)

  it("names the sender of the receive that paid an outgoing request, per request", () => {
    expect(payers([request()], [receive()])).toEqual([{ requestId: REQ, payer: "0xalice" }])
    expect(payers([request({ status: "cancelled" })], [receive()])).toHaveLength(1)
  })

  it("names each request's own payer when one transaction paid two", () => {
    const rows = [
      receive({ id: TX, requestId: "a", senderL2Address: "0xalice" }),
      receive({ id: `${TX}:1`, requestId: "b", senderL2Address: "0xbob", from: "bob" }),
    ]
    const requests = [request({ id: "a" }), request({ id: "b", contactTag: "bob" })]
    expect(payers(requests, rows)).toEqual([
      { requestId: "a", payer: "0xalice" },
      { requestId: "b", payer: "0xbob" },
    ])
  })

  it("names nobody for a recorded approval, an unpaid, incoming, or deposit-paid request", () => {
    expect(payers([request({ payerApproved: true })], [receive()])).toEqual([])
    expect(payers([request()], [])).toEqual([])
    expect(payers([request({ direction: "incoming" })], [receive()])).toEqual([])
    const link = request({ kind: "link", contactTag: "", sipaAddress: SIPA })
    const claimed = resolveRequests([link], { rows: [], deposits: [deposit()] })
    const sameHash = receive({ txHash: "0xclaim", requestId: undefined })
    expect(payersToApprove(claimed, [sameHash])).toEqual([])
  })
})

describe("payerApprovals", () => {
  afterEach(() => void vi.useRealTimers())
  const settle = () => new Promise((resolve) => setTimeout(resolve))
  /** The task in a runtime of its own; returns its stop. */
  const running = (deps: Parameters<typeof payerApprovals>[0]) => {
    const runtime = sessions(startRuntime)
    runtime.tasks.push(payerApprovals(deps))
    runtime.start()
    return runtime.end
  }

  /** A contacts book where `approve` makes a wallet-added contact full, as `approveContact` does. */
  async function watch(backend: MemoryBackend = memoryBackend()) {
    const { requests, payments } = await open(backend)
    const rows = memoryStore<readonly Transaction[]>([])
    const autoAdded = new Map<string, boolean>()
    const approve = vi.fn(async (address: string) => {
      if (autoAdded.has(address)) autoAdded.set(address, false)
    })
    const stop = running({ requests, rows: rows.readonly, approve })
    const receiveAll = (txs: Transaction[]) => {
      rows.set(txs)
      payments.set({ rows: txs, deposits: [], loaded: true, failed: false })
    }
    return { requests, receiveAll, autoAdded, approve, stop }
  }

  it("approves a newly paid request's payer once, and records it", async () => {
    const { requests, receiveAll, autoAdded, approve } = await watch()
    await requests.add(request())
    autoAdded.set("0xalice", true)
    receiveAll([receive()])
    await settle()
    expect(autoAdded.get("0xalice")).toBe(false)
    expect((await requests.get(REQ))?.payerApproved).toBe(true)
    receiveAll([receive(), receive({ id: "b", txHash: "0xb", requestId: undefined })])
    await settle()
    expect(approve).toHaveBeenCalledTimes(1)
  })

  it("leaves a deleted payer that an unrelated transfer adds back as the wallet added it", async () => {
    const { requests, receiveAll, autoAdded } = await watch()
    await requests.add(request())
    autoAdded.set("0xalice", true)
    receiveAll([receive()])
    await settle()
    // Deleted, then added back by a transfer that pays no request.
    autoAdded.set("0xalice", true)
    receiveAll([receive(), receive({ id: "b", txHash: "0xb", requestId: undefined })])
    await settle()
    expect(autoAdded.get("0xalice")).toBe(true)
  })

  it("approves again 1 s after an approval failed, and stops when told", async () => {
    const { requests, receiveAll, approve, stop } = await watch()
    vi.useFakeTimers()
    approve.mockRejectedValueOnce(new Error("locked"))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await requests.add(request())
    receiveAll([receive()])
    await vi.advanceTimersByTimeAsync(999)
    expect(approve).toHaveBeenCalledTimes(1)
    expect((await requests.get(REQ))?.payerApproved).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(approve).toHaveBeenCalledTimes(2)
    expect((await requests.get(REQ))?.payerApproved).toBe(true)
    stop()
    await requests.add(request({ id: "next" }))
    receiveAll([receive(), receive({ id: "c", txHash: "0xc", requestId: "next" })])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(approve).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  it("never approves the payer of a request paid before the migration", async () => {
    const backend = memoryBackend()
    const paid = { ...request(), status: "fulfilled", fulfillmentTxHash: TX }
    backend.entries.set(REQUEST_STORAGE_KEY, JSON.stringify({ requests: [paid] }))
    const { receiveAll, approve } = await watch(backend)
    receiveAll([receive()])
    await settle()
    expect(approve).not.toHaveBeenCalled()
  })

  it("approves only from a saved payment: a receive whose save failed names no one until saved", async () => {
    const backend = memoryBackend()
    const transfers = createTransfers({ db: openDatabase(backend), now: () => Date.now() })
    const paying = transfers.where("request", {})
    const payments = derived([paying], (rows) => ({ ...rows, rows: rows.records, deposits: [] }))
    const requests = createRequests({
      milestones: { reached: () => true },
      db: openDatabase(memoryBackend()),
      payments,
    })
    await requests.add(request())
    const approve = vi.fn(async () => undefined)
    const stop = running({ requests, rows: derived([paying], (rows) => rows.records), approve })
    const { txHash, from, senderL2Address, requestId, amountAtomic, token, timestamp } = receive()
    const payment = {
      txHash,
      from: from ?? "",
      senderL2Address: senderL2Address ?? "",
      to: "me",
      requestId,
      amountAtomic,
      token,
      timestamp,
      networkId: "net",
    }
    const scan = () => transfers.record(scannedRow(payment))
    await transfers.ready
    backend.failing.commits = true
    await expect(scan()).rejects.toMatchObject({ code: "unknown" })
    expect(approve).not.toHaveBeenCalled()
    backend.failing.commits = false
    await scan()
    await vi.waitFor(() => expect(approve).toHaveBeenCalledWith("0xalice"))
    stop()
  })
})

describe("requests: writes", () => {
  it("runs writes in order: a cancel behind a decline reads the decline", async () => {
    const { requests } = await open()
    await requests.add(request())
    const declining = requests.decline(REQ)
    const cancelling = requests.cancel(REQ)
    expect(await declining).toEqual({ applied: true })
    expect(await cancelling).toEqual({ applied: false })
    expect(requests.view.get()[0].status).toBe("declined")
  })

  it("keeps nothing of a failed write: the request reads as it was saved", async () => {
    const backend = memoryBackend()
    const { requests } = await open(backend)
    await requests.add(request())
    backend.failing.commits = true
    await expect(requests.decline(REQ)).rejects.toMatchObject({ code: "unknown" })
    expect((await requests.get(REQ))?.status).toBe("pending")
    expect(requests.view.get()[0].status).toBe("pending")
  })
})
