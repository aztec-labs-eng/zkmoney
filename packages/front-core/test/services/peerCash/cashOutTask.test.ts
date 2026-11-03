import { describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import { openDatabase } from "../../../src/engine/database"
import { memoryBackend } from "../../../src/engine/memoryBackend"
import { attestedCctpMessage } from "../../../src/core/services/peerCash/circleIris"
import { cashOutTransition } from "../../../src/core/services/peerCash/cashOutRecord"
import { createCashOuts } from "../../../src/core/services/peerCash/cashOuts"
import {
  advanceCashOut,
  freeCashOutIndex,
  recoverCashOuts,
  type CashOutPorts,
} from "../../../src/core/services/peerCash/cashOutTask"
import { addr, cashOut } from "./fixtures"

const TX = `0x${"ab".repeat(32)}` as Hex
const MESSAGE = { message: "0x01" as Hex, attestation: "0x02" as Hex }

function ports(patch: { [K in keyof CashOutPorts]?: Partial<CashOutPorts[K]> } = {}) {
  const account = (index: number) => ({ address: addr(String(index + 1).padStart(2, "c")) })
  const live = {
    account: vi.fn(account),
    releaseTx: vi.fn(async () => undefined as Hex | null | undefined),
    attestation: vi.fn(async () => MESSAGE),
    base: {
      ethBalance: vi.fn(async () => 1n),
      usdcBalance: vi.fn(async () => 0n),
      nonce: vi.fn(async () => 0),
      mint: vi.fn(async () => TX),
      send: vi.fn(async () => TX),
      ...patch.base,
    },
    peer: {
      open: vi.fn(async () => ({ depositId: "esc_1" })),
      order: vi.fn(async () => ({ sold: 0n, closed: false, canClose: true })),
      orders: vi.fn(async () => []),
      close: vi.fn(async () => {}),
      ...patch.peer,
    },
    bridgeBack: {
      depositAddress: vi.fn(async () => addr("de")),
      quote: vi.fn(async () => ({ txs: [{ chainId: 8453, to: addr("ac"), data: "0x" as Hex }] })),
      status: vi.fn(async () => undefined),
      ...patch.bridgeBack,
    },
    ...(patch.releaseTx ? { releaseTx: patch.releaseTx } : {}),
    ...(patch.attestation ? { attestation: patch.attestation } : {}),
  }
  return live as unknown as CashOutPorts & typeof live
}

describe("cashOutTransition", () => {
  it("walks a sale from the burn to a sold-out order", () => {
    let record = cashOut()
    record = cashOutTransition(record, { type: "released", tx: TX }, 2)
    expect(record).toMatchObject({ phase: "minting", releaseTx: TX, updatedAt: 2 })
    record = cashOutTransition(record, { type: "minted", tx: TX }, 3)
    record = cashOutTransition(record, { type: "listed", depositId: "esc_1", amount: 99n }, 4)
    expect(record).toMatchObject({ phase: "selling", listed: 99n, sold: 0n })
    record = cashOutTransition(record, { type: "progress", sold: 40n, closed: false }, 5)
    expect(record).toMatchObject({ phase: "selling", sold: 40n })
    record = cashOutTransition(record, { type: "progress", sold: 99n, closed: true }, 6)
    expect(record.phase).toBe("done")
  })

  it("sends what a closed order did not sell back home", () => {
    const selling = cashOut({ phase: "selling", depositId: "esc_1", listed: 99n, sold: 0n })
    const closed = cashOutTransition(selling, { type: "progress", sold: 40n, closed: true }, 2)
    expect(closed.phase).toBe("returning")
    const sent = cashOutTransition(closed, { type: "returnSent", tx: TX, to: addr("de") }, 3)
    expect(cashOutTransition(sent, { type: "returnRefunded" }, 4).returnTx).toBeUndefined()
    expect(cashOutTransition(sent, { type: "returned" }, 4).phase).toBe("done")
  })

  it("ignores an event for another phase, and anything after the end", () => {
    const record = cashOut()
    expect(cashOutTransition(record, { type: "minted" }, 2)).toBe(record)
    const failed = cashOutTransition(record, { type: "failed", error: "x" }, 2)
    expect(cashOutTransition(failed, { type: "released", tx: TX }, 3)).toBe(failed)
  })
})

describe("advanceCashOut", () => {
  it("waits for the release, then moves on with its tx", async () => {
    const live = ports()
    expect(await advanceCashOut(cashOut(), live)).toBeUndefined()
    live.releaseTx.mockResolvedValueOnce(TX)
    expect(await advanceCashOut(cashOut(), live)).toEqual({ type: "released", tx: TX })
    live.releaseTx.mockResolvedValueOnce(null)
    expect(await advanceCashOut(cashOut(), live)).toMatchObject({ type: "failed" })
  })

  it("mints only once the gas lane's ETH is there, and skips a mint someone else made", async () => {
    const minting = cashOut({ phase: "minting", releaseTx: TX })
    const live = ports({ base: { ethBalance: vi.fn(async () => 0n) } })
    expect(await advanceCashOut(minting, live)).toBeUndefined()
    expect(live.base.mint).not.toHaveBeenCalled()
    live.base.ethBalance.mockResolvedValue(1n)
    expect(await advanceCashOut(minting, live)).toEqual({ type: "minted", tx: TX })
    expect(live.base.mint).toHaveBeenCalledWith(live.account(0), MESSAGE)
    live.base.usdcBalance.mockResolvedValue(minting.minUsdc)
    expect(await advanceCashOut(minting, live)).toEqual({ type: "minted" })
  })

  it("lists the whole USDC balance with the record's payouts", async () => {
    const live = ports({ base: { usdcBalance: vi.fn(async () => 99n) } })
    const record = cashOut({ phase: "listing" })
    expect(await advanceCashOut(record, live)).toEqual({
      type: "listed",
      depositId: "esc_1",
      amount: 99n,
    })
    expect(live.peer.open).toHaveBeenCalledWith(live.account(0), 99n, record.payouts)
  })

  it("reports fills, and closes the order once the user stops it", async () => {
    const selling = cashOut({ phase: "selling", depositId: "esc_1", listed: 99n, sold: 0n })
    const live = ports()
    expect(await advanceCashOut(selling, live)).toBeUndefined()
    live.peer.order.mockResolvedValueOnce({ sold: 40n, closed: false, canClose: true })
    expect(await advanceCashOut(selling, live)).toEqual({
      type: "progress",
      sold: 40n,
      closed: false,
    })
    live.peer.order
      .mockResolvedValueOnce({ sold: 40n, closed: false, canClose: true })
      .mockResolvedValueOnce({ sold: 40n, closed: true, canClose: false })
    expect(await advanceCashOut({ ...selling, stopping: true }, live)).toEqual({
      type: "progress",
      sold: 40n,
      closed: true,
    })
    expect(live.peer.close).toHaveBeenCalledWith(live.account(0), "esc_1")
  })

  it("bridges unsold USDC to a fresh deposit address, then waits for the fill", async () => {
    const live = ports({ base: { usdcBalance: vi.fn(async () => 59n) } })
    const returning = cashOut({ phase: "returning" })
    expect(await advanceCashOut(returning, live)).toEqual({
      type: "returnSent",
      tx: TX,
      to: addr("de"),
    })
    expect(live.bridgeBack.quote).toHaveBeenCalledWith(returning.address, 59n, addr("de"))
    const sent = { ...returning, returnTx: TX }
    expect(await advanceCashOut(sent, live)).toBeUndefined()
    live.bridgeBack.status.mockResolvedValueOnce({ status: "filled", fillTxHash: TX })
    expect(await advanceCashOut(sent, live)).toEqual({ type: "returned" })
    live.bridgeBack.status.mockResolvedValueOnce({ status: "refunded" })
    expect(await advanceCashOut(sent, live)).toEqual({ type: "returnRefunded" })
  })
})

describe("recovery", () => {
  it("skips used accounts for a new index and files their open orders", async () => {
    const store = createCashOuts({ db: openDatabase(memoryBackend()) })
    const used = new Set<Address>([addr("c1"), addr("c2")])
    const live = ports({
      base: {
        nonce: vi.fn(async (address: Address) => (used.has(address) ? 1 : 0)),
        ethBalance: vi.fn(async () => 0n),
      },
      peer: {
        orders: vi.fn(async (owner: Address) =>
          owner === addr("c1")
            ? [{ depositId: "esc_1", listed: 99n, sold: 9n, closed: false, canClose: true }]
            : [],
        ),
      },
    })
    expect(await freeCashOutIndex(store, live)).toBe(2)
    expect(await recoverCashOuts(store, live, 5)).toBe(2)
    const records = store.view.get().records
    expect(records.map((r) => [r.index, r.phase, r.depositId])).toEqual([
      [0, "selling", "esc_1"],
      [1, "returning", undefined],
    ])
    expect(await recoverCashOuts(store, live, 6)).toBe(0)
    expect(store.nextIndex()).toBe(2)
  })
})

describe("attestedCctpMessage", () => {
  const respond = (status: number, body: unknown) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status }))

  it("returns the message once Circle attests it", async () => {
    const fetchImpl = respond(200, { messages: [{ ...MESSAGE, status: "complete" }] })
    expect(await attestedCctpMessage(TX, fetchImpl)).toEqual(MESSAGE)
    expect(String(fetchImpl.mock.calls[0]![0])).toContain(`/v2/messages/0?transactionHash=${TX}`)
  })

  it("waits while Circle has not seen or not attested it", async () => {
    expect(await attestedCctpMessage(TX, respond(404, {}))).toBeUndefined()
    const pending = respond(200, {
      messages: [{ message: "0x01", status: "pending_confirmations" }],
    })
    expect(await attestedCctpMessage(TX, pending)).toBeUndefined()
    await expect(attestedCctpMessage(TX, respond(500, {}))).rejects.toThrow("500")
  })
})
