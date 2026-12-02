/** Guards: a halted upgrade's bug report names where it stopped and never carries a hash. */
import type { MetadataMigrationRecord } from "@obsidion/front-core"
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

// Before the report's endpoint is read.
vi.hoisted(() => vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.zk.test"))

import { haltId, sendHaltReport, useHaltReport } from "../../../src/ui/migration/haltReport"
import { DemoModeContext } from "../../../src/dev/demoFlag"
import { AnalyticsContext } from "../../../src/lib/analytics"
import { testAnalytics } from "../../support/analytics"
import { testDemo } from "../../support/demo"

const HASH = `0x${"ab".repeat(32)}`
const halted: MetadataMigrationRecord = {
  id: "run",
  binding: "b",
  phase: "needsAttention",
  allowance: "registered",
  halt: "reverted",
  haltedIn: "subscribing",
  bootstrapTx: HASH,
  bootstrapStatus: "included",
  subscriptionTx: HASH,
  subscriptionStatus: "reverted",
  error: { code: "migration.stepUnfinished", detail: `subscription ${HASH} reverted` },
}

afterEach(() => vi.unstubAllGlobals())

describe("a halted upgrade's bug report", () => {
  it("names the halt, its phase and each transaction's state", () => {
    expect(haltId(halted)).toBe(
      "reverted/subscribing/bootstrap:included/subscription:reverted/allowance:registered/funds:none",
    )
  })

  it("sends the halt's id and none of its hashes", async () => {
    const bodies: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        bodies.push(init.body)
        return new Response(null, { status: 201 })
      }),
    )
    expect(await sendHaltReport(testAnalytics(), halted)).toBe(true)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).not.toContain(HASH)
    expect(JSON.parse(bodies[0]!)).toMatchObject({ message: haltId(halted), context: "migration" })
  })
})

describe("a halted upgrade's report button", () => {
  let root: Root
  let report: ReturnType<typeof useHaltReport>
  const Harness = ({ record }: { record: MetadataMigrationRecord }) => {
    report = useHaltReport(record)
    return null
  }
  const show = (record: MetadataMigrationRecord) =>
    act(async () =>
      root.render(
        createElement(
          DemoModeContext.Provider,
          { value: testDemo() },
          createElement(
            AnalyticsContext.Provider,
            { value: testAnalytics() },
            createElement(Harness, { record }),
          ),
        ),
      ),
    )
  const replies: ((status: number) => void)[] = []

  afterEach(() => {
    act(() => root.unmount())
    replies.length = 0
  })

  const mount = async (record: MetadataMigrationRecord) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) =>
            replies.push((status) => resolve(new Response(null, { status }))),
          ),
      ),
    )
    root = createRoot(document.createElement("div"))
    await show(record)
  }
  const reply = (index: number, status: number) => act(async () => replies[index]!(status))

  it("reads as unsent for another run's halt and for a new halt of the same run", async () => {
    await mount(halted)
    await act(async () => void report.send())
    await reply(0, 201)
    expect(report.status).toBe("sent")
    await show({ ...halted, id: "other" })
    expect(report.status).toBe("idle")
    await show({ ...halted, haltedIn: "recovering" })
    expect(report.status).toBe("idle")
    await show(halted)
    expect(report.status).toBe("sent")
  })

  it("leaves the next report alone when an earlier send finishes late", async () => {
    await mount(halted)
    await act(async () => void report.send())
    await show({ ...halted, id: "other" })
    await act(async () => void report.send())
    await reply(0, 201)
    expect(report.status).toBe("sending")
    await reply(1, 500)
    expect(report.status).toBe("failed")
  })
})
