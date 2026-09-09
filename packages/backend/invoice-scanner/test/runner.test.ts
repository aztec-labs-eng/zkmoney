import { describe, expect, it, vi } from "vitest"
import { startScanRunner, type RunnerTenant } from "../src/scan/runner.js"
import { recorder } from "./harness/scan.js"

const tenants: RunnerTenant[] = [
  { tenantId: "a", mailbox: "a@x.example" },
  { tenantId: "b", mailbox: "b@x.example" },
  { tenantId: "c", mailbox: "c@x.example" },
]

/** A timer that never fires on its own, so a test drives the cycles itself. */
const manualTimer = () => {
  const setTimer = vi.fn(() => ({ unref: () => {} })) as unknown as typeof setInterval
  return { setTimer, clearTimer: vi.fn() as unknown as typeof clearInterval }
}

describe("startScanRunner", () => {
  it("scans every tenant in a pass", async () => {
    const scanned: string[] = []
    const runner = startScanRunner({
      ...manualTimer(),
      listTenants: async () => tenants,
      scanTenant: async (t) => {
        scanned.push(t.tenantId)
      },
      intervalMs: 1_000,
      concurrency: 2,
      report: recorder(),
    })

    await runner.runOnce()

    expect(scanned.sort()).toEqual(["a", "b", "c"])
  })

  it("keeps scanning the others when one tenant throws", async () => {
    const scanned: string[] = []
    const report = recorder()
    const runner = startScanRunner({
      ...manualTimer(),
      listTenants: async () => tenants,
      scanTenant: async (t) => {
        if (t.tenantId === "a") throw new Error("grant revoked")
        scanned.push(t.tenantId)
      },
      intervalMs: 1_000,
      concurrency: 1,
      report,
    })

    await expect(runner.runOnce()).resolves.toBeUndefined()
    expect(scanned).toEqual(["b", "c"])
    expect(report.events).toContainEqual(
      expect.objectContaining({ event: "scan.aborted", tenantId: "a", error: "grant revoked" }),
    )
  })

  it("honours the concurrency bound", async () => {
    let inFlight = 0
    let peak = 0
    const runner = startScanRunner({
      ...manualTimer(),
      listTenants: async () => tenants,
      scanTenant: async () => {
        inFlight++
        peak = Math.max(peak, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 1))
        inFlight--
      },
      intervalMs: 1_000,
      concurrency: 2,
      report: recorder(),
    })

    await runner.runOnce()

    expect(peak).toBe(2)
  })

  it("joins a cycle already running rather than starting a second one", async () => {
    let passes = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const runner = startScanRunner({
      ...manualTimer(),
      listTenants: async () => {
        passes++
        return [tenants[0] as RunnerTenant]
      },
      scanTenant: () => gate,
      intervalMs: 1_000,
      concurrency: 1,
      report: recorder(),
    })

    const first = runner.runOnce()
    const second = runner.runOnce()
    release()
    await Promise.all([first, second])

    expect(passes).toBe(1)
  })

  it("survives a tenant list that cannot be read", async () => {
    const report = recorder()
    const runner = startScanRunner({
      ...manualTimer(),
      listTenants: async () => {
        throw new Error("store down")
      },
      scanTenant: async () => {},
      intervalMs: 1_000,
      concurrency: 1,
      report,
    })

    await expect(runner.runOnce()).resolves.toBeUndefined()
    expect(report.events).toContainEqual(
      expect.objectContaining({ event: "scan.aborted", tenantId: "*" }),
    )
  })

  it("stops starting tenants once it has been stopped", async () => {
    const timer = manualTimer()
    const scanned: string[] = []
    let firstStarted!: () => void
    const started = new Promise<void>((resolve) => {
      firstStarted = resolve
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })

    const runner = startScanRunner({
      ...timer,
      listTenants: async () => tenants,
      scanTenant: async () => {
        scanned.push("scanned")
        if (scanned.length === 1) {
          firstStarted()
          await gate
        }
      },
      intervalMs: 1_000,
      concurrency: 1,
      report: recorder(),
    })

    const pass = runner.runOnce()
    await started
    const stopping = runner.stop()
    release()
    await Promise.all([pass, stopping])

    expect(scanned).toHaveLength(1)
    expect(timer.clearTimer).toHaveBeenCalled()
  })
})
