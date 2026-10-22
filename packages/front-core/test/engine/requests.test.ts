import { describe, expect, it } from "vitest"
import type { SIPADepositRecord } from "../../src/core/services/deposits/SIPADepositStore"
import { REQUEST_STORAGE_KEY } from "../../src/core/storages/storage-constants"
import { createMemoryKv } from "../../src/engine/kv"
import {
  createRequests,
  payerToApprove,
  resolveRequests,
  type StoredRequest,
} from "../../src/engine/requests"
import type { TokenTransaction, Transaction } from "../../src/types/transactions"

const TOKEN = "0x" + "aa".repeat(32)
const TX = "0x" + "ab".repeat(32)
const REQ = "0x" + "0c".repeat(32)
const SIPA = "0xabcdef0123456789abcdef0123456789abcdef01"

const request = (over: Partial<StoredRequest> = {}): StoredRequest => ({
  id: REQ,
  contactTag: "alice",
  amount: 1,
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
  token: { address: TOKEN, name: "DAI", symbol: "DAI", decimals: 6, logo: "", amount: 1, price: 1 },
  ...over,
})

const deposit = (over: Partial<SIPADepositRecord> = {}) =>
  ({
    sipaAddress: SIPA,
    phase: "claimed",
    amount: "1",
    netAmount: "1000000",
    claimTxHash: "0xclaim",
    ...over,
  } as SIPADepositRecord)

const resolve = (
  requests: StoredRequest[],
  rows: Transaction[] = [],
  deposits: SIPADepositRecord[] = [],
) => Object.fromEntries(resolveRequests(requests, { rows, deposits }).map((r) => [r.id, r]))

describe("requests store", () => {
  it("imports the legacy blob once: a paid row stays paid, a missing kind is a contact's", async () => {
    const kv = createMemoryKv()
    const legacy = [
      { ...request({ id: "a" }), status: "fulfilled", fulfillmentTxHash: TX, kind: undefined },
      request({ id: "b", status: "declined" }),
      request({ id: "a", amount: 9 }),
    ]
    kv.setItem(REQUEST_STORAGE_KEY, JSON.stringify({ requests: legacy }))
    const requests = createRequests(kv)
    await requests.ready
    expect(requests.get("a")).toEqual({
      ...request({ id: "a" }),
      kind: "contact",
      status: "paid",
      fulfillmentTxHash: TX,
    })
    expect(requests.get("b")?.status).toBe("declined")
    kv.setItem(REQUEST_STORAGE_KEY, JSON.stringify({ requests: [request({ id: "c" })] }))
    expect(
      createRequests(kv)
        .list.get()
        .map((r) => r.id),
    ).toEqual(["a", "b"])
  })

  it("moves a request only from pending, and reminds only an outgoing one", async () => {
    const requests = createRequests(createMemoryKv())
    await requests.add(request({ id: "out" }))
    await requests.add(request({ id: "in", direction: "incoming" }))
    expect(await requests.addIfAbsent(request({ id: "out" }))).toEqual({ inserted: false })
    expect(await requests.markReminded("in", 5)).toEqual({ applied: false })
    expect(await requests.markReminded("out", 5)).toEqual({ applied: true })
    expect(await requests.decline("in")).toEqual({ applied: true })
    expect(await requests.cancel("in")).toEqual({ applied: false })
    expect(await requests.cancel("missing")).toEqual({ applied: false })
    expect(requests.get("out")?.remindedAt).toBe(5)
    await requests.remove("out")
    expect(requests.list.get().map((r) => r.id)).toEqual(["in"])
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

  it("needs the token and the whole amount, and a receive the network kept", () => {
    expect(resolve([request()], [receive({ amountAtomic: 999_999n })])[REQ].status).toBe("pending")
    const other = { ...receive().token, address: "0x" + "bb".repeat(32) }
    expect(resolve([request()], [receive({ token: other })])[REQ].status).toBe("pending")
    expect(resolve([request()], [receive({ status: "failed" })])[REQ].status).toBe("pending")
    expect(resolve([request()], [receive({ requestId: undefined })])[REQ].status).toBe("pending")
  })

  it("leaves a cancelled or declined outgoing request as the user left it", () => {
    expect(resolve([request({ status: "cancelled" })], [receive()])[REQ].status).toBe("cancelled")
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
})

describe("a request paid before payments were read from the chain", () => {
  async function migrated(rows: object[]) {
    const kv = createMemoryKv()
    kv.setItem(REQUEST_STORAGE_KEY, JSON.stringify({ requests: rows }))
    const requests = createRequests(kv)
    await requests.ready
    return requests.list.get()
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
    const requests = createRequests(createMemoryKv())
    for (const row of stored) await requests.add(row)
    expect(await requests.cancel(REQ)).toEqual({ applied: false })
    expect(await requests.markReminded(REQ, 1)).toEqual({ applied: false })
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
})

describe("payerToApprove", () => {
  it("names the sender of the receive that paid an outgoing request", () => {
    const paid = resolveRequests([request()], { rows: [receive()], deposits: [] })
    expect(payerToApprove(paid, receive())).toBe("0xalice")
    expect(payerToApprove(paid, receive({ txHash: "0xother" }))).toBeUndefined()
    const pending = resolveRequests([request()], { rows: [], deposits: [] })
    expect(payerToApprove(pending, receive())).toBeUndefined()
  })
})
