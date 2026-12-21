/** A Receive code's request read paid: a failed read of its payment is tried again, never dropped. */
import { describe, expect, it, vi } from "vitest"
import {
  createSipaDeposits,
  createTransfers,
  createRequests,
  memoryBackend,
  memoryStore,
  openDatabase,
  type ContactRow,
  type SipaDeposit,
  type StoredRequest,
  type TokenTransaction,
} from "@obsidion/front-core/headless"
import {
  ethereumPayment,
  shownPayment,
  watchRequestPayment,
  type PaidCode,
} from "../../../src/flows/receive/watchRequestPayment"
import type { ReceiveCode } from "@obsidion/front-core/headless"

const TOKEN = "0x" + "aa".repeat(32)
const TX = "0x" + "ab".repeat(32)
const REQ = "0x" + "0c".repeat(32)
/** One token of the 6-decimal request token. */
const ONE = { atomic: 1_000_000n, decimals: 6 }

const request: StoredRequest = {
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
  token: { address: TOKEN, name: "DAI", symbol: "DAI", decimals: 6, logo: "" },
}

describe("watchRequestPayment", () => {
  it("reads the payment again on the next update after a failed read", async () => {
    const backend = memoryBackend()
    const db = openDatabase(backend)
    const transfers = createTransfers({ db, now: () => Date.now() })
    await transfers.record({ ...receive, networkId: "0xnet" })
    const payments = memoryStore({ rows: [receive], deposits: [], loaded: true, failed: false })
    const requests = createRequests({
      milestones: { reached: () => true },
      db,
      payments: payments.readonly,
    })
    await requests.add(request)
    const off = requests.view.subscribe(() => {})
    await vi.waitFor(() => expect(requests.view.get()[0]?.status).toBe("fulfilled"))

    backend.failing = { reads: true }
    const onPaid = vi.fn()
    const stop = watchRequestPayment({ requestId: REQ } as ReceiveCode, {
      session: {
        requests,
        transfers,
        sipaDeposits: createSipaDeposits({ db, account: true, now: Date.now }),
      },
      contacts: () => [],
      onPaid,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onPaid).not.toHaveBeenCalled()

    backend.failing = {}
    payments.set({ rows: [receive], deposits: [], loaded: true, failed: false })
    await vi.waitFor(() =>
      expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ via: "private", amount: ONE })),
    )
    expect(onPaid).toHaveBeenCalledOnce()
    stop()
    off()
  })
})

describe("shownPayment", () => {
  it("reads whether the payer is a full contact from the contacts as they are now", () => {
    const paid: PaidCode = {
      via: "private",
      amount: ONE,
      payer: "@alice",
      payerId: "alice",
      hadAddress: true,
    }
    const alice = { id: "alice", addressKind: "aztec-l2" } as ContactRow
    expect(shownPayment(paid, [])).toEqual({
      via: "private",
      amount: ONE,
      payer: "@alice",
      hadAddress: true,
      added: false,
    })
    expect(shownPayment(paid, [alice])?.added).toBe(true)
    expect(shownPayment(paid, [{ ...alice, autoAdded: true }])?.added).toBe(false)
    expect(shownPayment(undefined, [alice])).toBeUndefined()
  })
})

describe("ethereumPayment", () => {
  it("pays a code that holds an address once the address's rail record is funded", () => {
    const code = { requestId: REQ, address: `0x${"5a".repeat(20)}` } as ReceiveCode
    const record = (amountAtomic: string) =>
      ({
        sipaAddress: code.address,
        phase: "broadcast",
        amountAtomic,
        tokenDecimals: 6,
      } as SipaDeposit)
    expect(ethereumPayment(code, record("0"))).toBeUndefined()
    expect(ethereumPayment({ ...code, address: undefined }, record("12500000"))).toBeUndefined()
    expect(ethereumPayment(code, undefined)).toBeUndefined()
    expect(ethereumPayment(code, record("12500000"))).toEqual({
      via: "ethereum",
      amount: { atomic: 12_500_000n, decimals: 6 },
    })
  })

  it("pays a code by all a sweep credited in parts", () => {
    const code = { requestId: REQ, address: `0x${"5a".repeat(20)}` } as ReceiveCode
    const part = (inboxIndex: string, netAmount: string) => ({
      inboxIndex,
      sweepTxHash: TX as `0x${string}`,
      netAmount,
    })
    const swept = {
      sipaAddress: code.address,
      phase: "claimed",
      amountAtomic: "2500000",
      netAmount: "2500000",
      tokenDecimals: 6,
      inboxIndex: "8",
      sweeps: [part("7", "10000000"), part("8", "2500000")],
    } as SipaDeposit
    expect(ethereumPayment(code, swept)).toEqual({
      via: "ethereum",
      amount: { atomic: 12_500_000n, decimals: 6 },
    })
  })
})
