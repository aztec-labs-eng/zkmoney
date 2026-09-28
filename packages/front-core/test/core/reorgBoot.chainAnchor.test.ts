/** The reorg gate's adapter over the chain monitor: fresh passes to decide on, the cached one to bind with. */
import { describe, expect, it, vi } from "vitest"

import { NODE_CHAIN_POLL_MS } from "../../src/core/services/chain/nodeChain"
import type { ChainPass, FinalityObservation } from "../../src/core/services/chain/NodeChainMonitor"
import { chainAnchorFromMonitor } from "../../src/core/reorgBoot"

function monitorWith(snapshots: (ChainPass | undefined)[]) {
  let inFlight: Promise<unknown> | undefined
  const runPass = vi.fn(() => {
    if (inFlight) return inFlight
    inFlight = new Promise((resolve) => setTimeout(resolve, 0)).finally(() => {
      inFlight = undefined
    })
    return inFlight
  })
  const snapshot = vi.fn(() => snapshots.shift())
  const finality: FinalityObservation = {
    takenAt: 1,
    l1Block: { number: 1, hash: "0x1", timestamp: 0 },
    provenCheckpoint: 1,
    archiveAt: async () => undefined,
  }
  const finalityObservation = vi.fn(async () => finality)
  return {
    monitor: { runPass, snapshot, finalityObservation } as never,
    runPass,
    snapshot,
    finality,
  }
}

const pass = (takenAt: number) => ({ takenAt } as ChainPass)

describe("chainAnchorFromMonitor", () => {
  it("takePass runs a pass (joining one in flight) and answers the snapshot after it", async () => {
    const { monitor, runPass } = monitorWith([pass(1), pass(2)])
    const anchor = chainAnchorFromMonitor(monitor)
    const [a, b] = await Promise.all([anchor.takePass(), anchor.takePass()])
    expect(runPass).toHaveBeenCalledTimes(2)
    expect(runPass).toHaveBeenCalledWith({ phase: "reorg" })
    expect(a).toEqual(pass(1))
    expect(b).toEqual(pass(2))
  })

  it("currentPass answers a fresh snapshot without a pass and runs one when it is stale", async () => {
    const now = 100_000
    const { monitor, runPass } = monitorWith([
      pass(now - 1_000),
      pass(now - NODE_CHAIN_POLL_MS - 1),
      pass(now),
    ])
    const anchor = chainAnchorFromMonitor(monitor, () => now)
    expect(await anchor.currentPass()).toEqual(pass(now - 1_000))
    expect(runPass).not.toHaveBeenCalled()
    expect(await anchor.currentPass()).toEqual(pass(now))
    expect(runPass).toHaveBeenCalledTimes(1)
  })

  it("finality answers the monitor's observation", async () => {
    const { monitor, finality } = monitorWith([])
    expect(await chainAnchorFromMonitor(monitor).finality()).toBe(finality)
  })
})
