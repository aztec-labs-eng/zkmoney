import { describe, expect, it, vi } from "vitest"

import {
  OperatorMonitor,
  classify,
  thresholdsFromOps,
  type MonitoredAccount,
} from "../src/funding/operatorMonitor.js"

const PER_OP = 1_000_000_000_000_000n // 0.001 ETH/op
const THRESHOLDS = thresholdsFromOps(PER_OP, { warn: 50, page: 20, critical: 5 })
const TARGET = PER_OP * 50n

type LogEntry = Record<string, unknown>

function monitorWith(account: MonitoredAccount, over: Partial<ConstructorParameters<typeof OperatorMonitor>[0]> = {}) {
  const logs: LogEntry[] = []
  const monitor = new OperatorMonitor({
    accounts: [account],
    thresholds: THRESHOLDS,
    autoTopUp: false,
    dailyTopUpCapWei: 0n,
    pollIntervalMs: 60_000,
    log: (e) => logs.push(e),
    now: () => 0,
    ...over,
  })
  return { monitor, logs }
}

const alarmsIn = (logs: LogEntry[]) => logs.filter((l) => ["warn", "page", "critical"].includes(l.level as string))

describe("thresholdsFromOps + classify", () => {
  it("turns op multiples into absolute wei", () => {
    expect(THRESHOLDS).toEqual({ warn: PER_OP * 50n, page: PER_OP * 20n, critical: PER_OP * 5n })
  })

  it("classifies into the most severe band", () => {
    expect(classify(PER_OP * 100n, THRESHOLDS)).toBe("ok")
    expect(classify(PER_OP * 30n, THRESHOLDS)).toBe("warn")
    expect(classify(PER_OP * 10n, THRESHOLDS)).toBe("page")
    expect(classify(PER_OP * 2n, THRESHOLDS)).toBe("critical")
  })
})

describe("OperatorMonitor.tick", () => {
  it("does not alarm when the balance is healthy", async () => {
    const { monitor, logs } = monitorWith({
      label: "paymasterDeposit",
      read: async () => PER_OP * 100n,
      topUpTargetWei: TARGET,
    })
    await monitor.tick()
    expect(alarmsIn(logs)).toEqual([])
  })

  it("pages below the page threshold but above critical", async () => {
    const { monitor, logs } = monitorWith({
      label: "bundlerEOA",
      read: async () => PER_OP * 10n,
      topUpTargetWei: TARGET,
    })
    await monitor.tick()
    const alarms = alarmsIn(logs)
    expect(alarms).toHaveLength(1)
    expect(alarms[0]).toMatchObject({ level: "page", account: "bundlerEOA" })
  })

  it("never transfers when auto-topup is off, even below critical", async () => {
    const topUp = vi.fn(async () => {})
    const { monitor, logs } = monitorWith({
      label: "paymasterDeposit",
      read: async () => PER_OP * 2n,
      topUp,
      topUpTargetWei: TARGET,
    })
    await monitor.tick()
    expect(topUp).not.toHaveBeenCalled()
    expect(alarmsIn(logs)[0]).toMatchObject({ level: "critical" })
  })

  it("tops up below critical when auto-topup is on and under the daily cap", async () => {
    const topUp = vi.fn(async () => {})
    const { monitor, logs } = monitorWith(
      { label: "paymasterDeposit", read: async () => PER_OP * 2n, topUp, topUpTargetWei: TARGET },
      { autoTopUp: true, dailyTopUpCapWei: PER_OP * 1000n },
    )
    await monitor.tick()
    expect(topUp).toHaveBeenCalledTimes(1)
    expect(topUp).toHaveBeenCalledWith(TARGET - PER_OP * 2n)
    expect(logs.some((l) => l.action === "topped-up")).toBe(true)
  })

  it("pages without transferring when a top-up would exceed the daily cap", async () => {
    const topUp = vi.fn(async () => {})
    const { monitor, logs } = monitorWith(
      { label: "paymasterDeposit", read: async () => PER_OP * 2n, topUp, topUpTargetWei: TARGET },
      { autoTopUp: true, dailyTopUpCapWei: PER_OP * 10n },
    )
    await monitor.tick()
    expect(topUp).not.toHaveBeenCalled()
    expect(logs.some((l) => l.level === "page" && l.reason === "daily top-up cap reached")).toBe(true)
  })

  it("enforces the daily cap cumulatively across ticks", async () => {
    const topUp = vi.fn(async () => {})
    // target - balance = 48 ops; cap = 50 ops → first tick tops up, second exceeds.
    const { monitor } = monitorWith(
      { label: "paymasterDeposit", read: async () => PER_OP * 2n, topUp, topUpTargetWei: TARGET },
      { autoTopUp: true, dailyTopUpCapWei: PER_OP * 50n },
    )
    await monitor.tick()
    await monitor.tick()
    expect(topUp).toHaveBeenCalledTimes(1)
  })

  it("survives a read failure and keeps polling the other account", async () => {
    const good = vi.fn(async () => PER_OP * 2n)
    const logs: LogEntry[] = []
    const monitor = new OperatorMonitor({
      accounts: [
        { label: "paymasterDeposit", read: async () => { throw new Error("rpc down") }, topUpTargetWei: TARGET },
        { label: "bundlerEOA", read: good, topUpTargetWei: TARGET },
      ],
      thresholds: THRESHOLDS,
      autoTopUp: false,
      dailyTopUpCapWei: 0n,
      pollIntervalMs: 60_000,
      log: (e) => logs.push(e),
      now: () => 0,
    })
    await monitor.tick()
    expect(good).toHaveBeenCalledTimes(1)
    expect(logs.some((l) => l.level === "error" && l.account === "paymasterDeposit")).toBe(true)
    expect(logs.some((l) => l.level === "critical" && l.account === "bundlerEOA")).toBe(true)
  })
})
