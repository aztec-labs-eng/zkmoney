/** The request detail sheet: the row it loads once, and the cancel chain's beat and races. */
import { describe, expect, it, vi } from "vitest"
import { memoryStore, type PaymentRequest } from "@obsidion/front-core/headless"
import {
  openRequestDetailFlow,
  type RequestDetailDeps,
} from "../../../src/flows/contacts/requestDetailFlow"

const ROW = {
  id: "req-1",
  contactTag: "alice",
  amount: 5,
  direction: "outgoing",
  status: "pending",
} as PaymentRequest

function world(over: Partial<RequestDetailDeps> = {}) {
  const reported: unknown[] = []
  let closed = 0
  let now = 10_000
  const seconds = memoryStore(now)
  /** Moves the page's clock on, ticking its seconds as the page does, and lets the beats it ends land. */
  const pass = async (ms: number) => {
    now += ms
    seconds.set(Math.floor(now / 1000) * 1000)
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  const deps: RequestDetailDeps = {
    requestId: ROW.id,
    initialStep: "detail",
    all: async () => [ROW],
    cancel: async () => true,
    platform: {
      telemetry: { event: () => {} },
      errors: { report: (error: unknown) => void reported.push(error) },
    } as unknown as RequestDetailDeps["platform"],
    clock: { now: () => now, seconds: seconds.readonly },
    ...over,
  }
  const flow = openRequestDetailFlow(deps, () => ({ onClose: () => void closed++ }))
  const shown = new AbortController()
  return { flow, shown, pass, reported, closed: () => closed }
}

async function opened(w: ReturnType<typeof world>) {
  w.flow.start(w.shown.signal)
  await vi.waitFor(() => expect(w.flow.state.get().row ?? w.closed()).toBeTruthy())
  return w
}

describe("the request detail sheet", () => {
  it("closes on a row the requests lack", async () => {
    const w = await opened(world({ all: async () => [] }))
    expect(w.flow.state.get().row).toBeUndefined()
    expect(w.closed()).toBe(1)
  })

  it("closes on a failed read, and logs the failure under its code", async () => {
    const failure = new Error("closed")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const all = async (): Promise<readonly PaymentRequest[]> => {
      throw failure
    }
    const w = await opened(world({ all }))
    expect(w.flow.state.get().row).toBeUndefined()
    expect(w.closed()).toBe(1)
    expect(warn).toHaveBeenCalledWith("[unknown]", failure)
    warn.mockRestore()
  })

  it("closes nothing for a row that loads after the sheet went", async () => {
    const w = world({ all: async () => [] })
    w.flow.start(w.shown.signal)
    w.shown.abort()
    await new Promise((resolve) => setImmediate(resolve))
    expect(w.closed()).toBe(0)
  })

  it("shows the cancelled beat, then closes; the sheet going drops the close", async () => {
    for (const leaves of [false, true]) {
      const w = await opened(world())
      w.flow.confirm()
      await w.flow.cancel()
      expect(w.flow.state.get()).toMatchObject({ step: "cancelled", busy: false })
      await w.pass(1000)
      expect(w.closed()).toBe(0)
      if (leaves) w.shown.abort()
      await w.pass(1000)
      expect(w.closed()).toBe(leaves ? 0 : 1)
      await w.pass(1000)
      expect(w.closed()).toBe(leaves ? 0 : 1)
    }
  })

  it("shows what the row became when the cancel lost the race", async () => {
    const settled = { ...ROW, status: "fulfilled" } as PaymentRequest
    let rows = [ROW]
    const w = await opened(
      world({
        all: async () => rows,
        cancel: async () => {
          rows = [settled]
          return false
        },
      }),
    )
    w.flow.confirm()
    await w.flow.cancel()
    expect(w.flow.state.get()).toEqual({ row: settled, step: "detail", busy: false })
    expect(w.closed()).toBe(0)
  })

  it("reports a failed cancel and stays on the confirm sheet", async () => {
    const failure = new Error("store closed")
    const w = await opened(
      world({
        cancel: async () => {
          throw failure
        },
      }),
    )
    w.flow.confirm()
    await w.flow.cancel()
    expect(w.flow.state.get()).toMatchObject({ step: "confirm", busy: false })
    expect(w.reported).toEqual([failure])
  })
})
