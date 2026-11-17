// @vitest-environment node
/** A Receive code's request read paid: reported once, by a receive carrying its id or a deposit to its address. */
import { describe, expect, it, vi } from "vitest"
import type { ContactRow } from "../../src/engine/contacts"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import type { ReceiveCode } from "../../src/engine/receiveCodes"
import { watchRequestPayment } from "../../src/engine/receiveCodeService"
import { createRequests, type StoredRequest } from "../../src/engine/requests"
import { createSipaDeposits, type SipaDeposit } from "../../src/engine/sipaDeposits"
import { memoryStore } from "../../src/engine/store"
import { createTransfers } from "../../src/engine/transfers"
import type { TokenTransaction, Transaction } from "../../src/types/transactions"
import { ada } from "./feedFixtures"

const TOKEN = "0x" + "aa".repeat(32)
const TX = "0x" + "ab".repeat(32)
const REQ = "0x" + "0c".repeat(32)
const SIPA = "0xabcdef0123456789abcdef0123456789abcdef01"

const request: StoredRequest = {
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
}
const receive: TokenTransaction = {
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
}
const claimed = {
  sipaAddress: SIPA,
  phase: "claimed",
  amount: "2.5",
  netAmount: "2500000",
  sweepTxHash: "0xclaim",
  networkId: "0xnet",
} as SipaDeposit

/** The account's stores over one database, with the payments the requests resolve from. */
async function stores(stored: StoredRequest, rows: Transaction[], deposits: SipaDeposit[] = []) {
  const backend = memoryBackend()
  const db = openDatabase(backend)
  const transfers = createTransfers({ db, now: () => Date.now() })
  for (const row of rows) await transfers.record({ ...row, networkId: "0xnet" })
  const payments = memoryStore({ rows, deposits, loaded: true, failed: false })
  const requests = createRequests({ db, payments: payments.readonly })
  await requests.add(stored)
  const sipaDeposits = createSipaDeposits({ db, account: true, now: () => Date.now() })
  for (const deposit of deposits) await sipaDeposits.adopt(deposit)
  const off = requests.view.subscribe(() => {})
  await vi.waitFor(() => expect(requests.view.get()[0]?.status).toBe("fulfilled"))
  return { backend, payments, session: { requests, transfers, sipaDeposits }, off }
}

describe("watchRequestPayment", () => {
  it("reads the payment again on the next update after a failed read", async () => {
    const { backend, payments, session, off } = await stores(request, [receive])
    backend.failing = { reads: true }
    const onPaid = vi.fn()
    const stop = watchRequestPayment({ requestId: REQ } as ReceiveCode, {
      session,
      contacts: () => [],
      onPaid,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onPaid).not.toHaveBeenCalled()

    backend.failing = {}
    payments.set({ rows: [receive], deposits: [], loaded: true, failed: false })
    await vi.waitFor(() =>
      expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ via: "private", amount: 1 })),
    )
    expect(onPaid).toHaveBeenCalledOnce()
    stop()
    off()
  })

  it("names a payer in the contacts once, and reports nothing after another update", async () => {
    const alice: ContactRow = {
      ...ada,
      id: "alice",
      name: "Alice",
      tag: "alice",
      address: "0xalice",
    }
    const { payments, session, off } = await stores(request, [receive])
    const onPaid = vi.fn()
    const stop = watchRequestPayment({ requestId: REQ } as ReceiveCode, {
      session,
      contacts: () => [alice],
      onPaid,
    })
    await vi.waitFor(() => expect(onPaid).toHaveBeenCalledOnce())
    expect(onPaid).toHaveBeenCalledWith({
      via: "private",
      amount: 1,
      payer: "Alice",
      payerId: "alice",
    })
    payments.set({ rows: [receive], deposits: [], loaded: true, failed: false })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onPaid).toHaveBeenCalledOnce()
    stop()
    off()
  })

  it("reports a deposit to the code's address as an Ethereum payment of what it credited", async () => {
    const link = { ...request, kind: "link", contactTag: "", sipaAddress: SIPA } as StoredRequest
    const { session, off } = await stores(link, [], [claimed])
    const onPaid = vi.fn()
    const stop = watchRequestPayment({ requestId: REQ, address: SIPA } as ReceiveCode, {
      session,
      contacts: () => [],
      onPaid,
    })
    await vi.waitFor(() => expect(onPaid).toHaveBeenCalledOnce())
    expect(onPaid).toHaveBeenCalledWith({ via: "ethereum", amount: 2.5 })
    stop()
    off()
  })

  it("reports nothing once stopped, though its read was in flight", async () => {
    const { payments, session, off } = await stores(request, [receive])
    const onPaid = vi.fn()
    const stop = watchRequestPayment({ requestId: REQ } as ReceiveCode, {
      session,
      contacts: () => [],
      onPaid,
    })
    stop()
    payments.set({ rows: [receive], deposits: [], loaded: true, failed: false })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(onPaid).not.toHaveBeenCalled()
    off()
  })
})
