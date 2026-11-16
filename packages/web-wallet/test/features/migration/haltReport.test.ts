/** Guards: a halted upgrade's bug report names where it stopped and never carries a hash. */
import type { MetadataMigrationRecord } from "@obsidion/front-core"
import { afterEach, describe, expect, it, vi } from "vitest"

// Before the report's endpoint is read.
vi.hoisted(() => vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.zk.test"))

import { haltId, sendHaltReport } from "../../../src/features/migration/haltReport"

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
  error: `subscription ${HASH} reverted`,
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
    expect(await sendHaltReport(halted)).toBe(true)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).not.toContain(HASH)
    expect(JSON.parse(bodies[0]!)).toMatchObject({ message: haltId(halted), context: "migration" })
  })
})
