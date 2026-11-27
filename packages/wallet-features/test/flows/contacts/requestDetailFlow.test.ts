/** The request detail sheet: the row it loads once, and the cancel chain's beat and races. */
import { afterEach, describe, expect, it, vi } from "vitest"
import type { PaymentRequest } from "@obsidion/front-core/headless"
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
  const deps: RequestDetailDeps = {
    requestId: ROW.id,
    initialStep: "detail",
    all: async () => [ROW],
    cancel: async () => true,
    platform: {
      telemetry: { event: () => {}, failureCode: () => "unknown" },
      errors: { report: (error: unknown) => void reported.push(error) },
    } as unknown as RequestDetailDeps["platform"],
    ...over,
  }
  const flow = openRequestDetailFlow(deps, () => ({ onClose: () => void closed++ }))
  const shown = new AbortController()
  return { flow, shown, reported, closed: () => closed }
}

async function opened(w: ReturnType<typeof world>) {
  w.flow.start(w.shown.signal)
  await vi.waitFor(() => expect(w.flow.state.get().row ?? w.closed()).toBeTruthy())
  return w
}

afterEach(() => {
  vi.useRealTimers()
})

describe("the request detail sheet", () => {
  it.each([
    { name: "a row the requests lack", all: async () => [] },
    {
      name: "a failed read",
      all: async () => {
        throw new Error("closed")
      },
    },
  ])("closes on $name", async ({ all }) => {
    const w = await opened(world({ all }))
    expect(w.flow.state.get().row).toBeUndefined()
    expect(w.closed()).toBe(1)
  })

  it("closes nothing for a row that loads after the sheet went", async () => {
    const w = world({ all: async () => [] })
    w.flow.start(w.shown.signal)
    w.shown.abort()
    await new Promise((resolve) => setImmediate(resolve))
    expect(w.closed()).toBe(0)
  })

  it("shows the cancelled beat, then closes; the sheet going drops the close", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    for (const leaves of [false, true]) {
      const w = await opened(world())
      w.flow.confirm()
      await w.flow.cancel()
      expect(w.flow.state.get()).toMatchObject({ step: "cancelled", busy: false })
      if (leaves) w.shown.abort()
      vi.advanceTimersByTime(1600)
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
