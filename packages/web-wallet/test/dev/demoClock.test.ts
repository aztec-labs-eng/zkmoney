/**
 * The demo tooling takes its time from the page's clock: a fake latency ends on the clock's first
 * whole second past it, and a stamp reads the clock the tooling is given, whatever the system's
 * reads.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import { createClock, memoryStore } from "@obsidion/front-core"
import { delay } from "../../src/dev/delay"
import { playJourney } from "../../src/dev/demoMock"
import { demoCodeDeps } from "../../src/dev/demoReceiveCode"
import { createL1RpcHandler, DEMO_RECEIPT_DELAY_MS } from "../../src/dev/fakeL1Rpc"
import { fakeL1Wallet } from "../../src/dev/fakeL1Wallet"
import { WITHDRAW_MOCKS } from "../../src/dev/mockWithdraw/mockWithdraw"

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

describe("a demo latency", () => {
  /** The page's clock over fake timers that start half a second past a whole second. */
  const clock = { now: () => Date.now(), seconds: createClock(1_000, () => Date.now()) }
  beforeEach(() => vi.useFakeTimers({ now: 1_700_000_000_500 }))
  afterEach(() => vi.useRealTimers())

  it("of a mock ends on the page clock's first whole second past it", async () => {
    let ended = false
    void delay(clock, 450).then(() => (ended = true))
    await vi.advanceTimersByTimeAsync(450)
    expect(ended).toBe(false)
    await vi.advanceTimersByTimeAsync(50)
    expect(ended).toBe(true)
  })

  it("before a journey's step ends on the page clock's first whole second past it", async () => {
    const run = vi.fn(async () => {})
    playJourney({ page: clock, leaving: memoryStore(false) } as never, [{ at: 1_000, run }])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(500)
    expect(run).toHaveBeenCalledOnce()
  })

  it("of the fake wallet ends on the page clock's first whole second past it", async () => {
    const wallet = fakeL1Wallet(
      { wagmi: {} as never },
      { chainId: 1, connected: true, clock: () => clock },
    )
    void wallet.switchNetwork(10)
    await vi.advanceTimersByTimeAsync(600)
    expect(wallet.view.get()).toMatchObject({ connecting: true, chainId: 1 })
    await vi.advanceTimersByTimeAsync(900)
    expect(wallet.view.get()).toMatchObject({ connecting: false, chainId: 10 })
  })
})

describe("a demo stamp", () => {
  /** A page clock a thousand days after the epoch, far from the system's. */
  const PAGE_AT = 1_000 * DAY_MS

  it("of the fake L1 ages its transactions, its head and its blocks on the page's clock", async () => {
    let at = PAGE_AT
    const handle = createL1RpcHandler(1, () => at)
    const hash = (await handle("eth_sendTransaction")) as Hex
    const head = BigInt((await handle("eth_blockNumber")) as Hex)
    expect(await handle("eth_getTransactionReceipt", [hash])).toBeNull()
    at += DEMO_RECEIPT_DELAY_MS
    expect(await handle("eth_getTransactionReceipt", [hash])).toMatchObject({ status: "0x1" })
    expect(BigInt((await handle("eth_blockNumber")) as Hex)).toBeGreaterThan(head)
    expect(await handle("eth_getBlockByNumber", ["latest", false])).toMatchObject({
      timestamp: `0x${Math.floor(at / 1_000).toString(16)}`,
    })
  })

  it("of a Receive code names the page clock's day", async () => {
    const deps = demoCodeDeps("alice", {} as never, () => PAGE_AT + 5)
    expect(await deps.readyAddress()).toMatchObject({ day: 1_000 })
  })

  it("of a withdrawal mock's record dates from the page's clock", () => {
    const { record } = WITHDRAW_MOCKS["done-dai"].start!([], 1, PAGE_AT)
    for (const stamp of [record!.startTime, record!.phaseEnteredAt!]) {
      expect(stamp).toBeLessThanOrEqual(PAGE_AT)
      expect(stamp).toBeGreaterThan(PAGE_AT - HOUR_MS)
    }
  })
})
