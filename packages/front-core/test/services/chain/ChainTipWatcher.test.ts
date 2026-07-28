import { afterEach, describe, expect, it } from "vitest"
import {
  ChainTipWatcher,
  type ChainTipEvent,
} from "../../../src/core/services/chain/ChainTipWatcher"
import { makeTips } from "../../__test-helpers__/chainTips"

/** Scripted chain: mutable height→hash map behind the node adapter. */
function makeChain(opts: { slotDurationSeconds?: number | "throw" } = {}) {
  const hashes = new Map<number, string>()
  const tipHeight = () => (hashes.size === 0 ? 0 : Math.max(...hashes.keys()))
  let provenTip: number | undefined
  return {
    /** Write hashes for heights from..to with the given fork tag. */
    setRange(from: number, to: number, tag = "a") {
      for (let h = from; h <= to; h++) hashes.set(h, `${tag}-${h}`)
    },
    /** Reorg: drop heights >= from, write new-fork hashes from..tip. */
    rewriteFrom(from: number, tip: number, tag: string) {
      for (const h of [...hashes.keys()]) if (h >= from) hashes.delete(h)
      for (let h = from; h <= tip; h++) hashes.set(h, `${tag}-${h}`)
    },
    /** Prune: drop heights above tip, keeping existing hashes. */
    truncate(tip: number) {
      for (const h of [...hashes.keys()]) if (h > tip) hashes.delete(h)
    },
    /** Proven tip the fake reports; bounds backfill. */
    setProvenTip(n: number | undefined) {
      provenTip = n
    },
    node: {
      async getChainTips() {
        return makeTips(
          { proposed: tipHeight(), proven: provenTip },
          (n) => hashes.get(n) ?? `missing-${n}`,
        )
      },
      async getBlockHeader(n: number) {
        const hash = hashes.get(n)
        return hash === undefined ? undefined : { number: n, hash }
      },
      async getL1Constants() {
        if (opts.slotDurationSeconds === "throw") throw new Error("constants unavailable")
        return { slotDuration: opts.slotDurationSeconds as number }
      },
    },
  }
}

/** Manual scheduler: captures the interval callback for explicit awaited ticks. */
function makeSched() {
  let cb: (() => unknown) | null = null
  let setCalls = 0
  const intervals: number[] = []
  return {
    scheduler: {
      setInterval: (fn: () => void, ms: number) => {
        cb = fn
        setCalls++
        intervals.push(ms)
        return 1
      },
      clearInterval: (_handle: unknown) => {
        cb = null
      },
    },
    tick: async () => {
      await cb?.()
    },
    setCalls: () => setCalls,
    intervals: () => intervals,
    hasTimer: () => cb !== null,
  }
}

function setup(
  opts: { windowDepth?: number; slotDurationSeconds?: number | "throw"; derive?: boolean } = {},
) {
  ChainTipWatcher.reset()
  const chain = makeChain({ slotDurationSeconds: opts.slotDurationSeconds })
  const sched = makeSched()
  const events: ChainTipEvent[] = []
  const watcher = ChainTipWatcher.get({
    node: chain.node,
    windowDepth: opts.windowDepth ?? 8,
    scheduler: sched.scheduler,
    // pinning skips the slot-duration read; the cadence tests opt out
    ...(opts.derive ? {} : { pollIntervalMs: 10_000 }),
  })
  watcher.subscribe((e) => events.push(e))
  watcher.start()
  return { chain, sched, events, watcher }
}

/** Warm the window: seed at tip, then extend over a few blocks. */
async function warmTo(chain: ReturnType<typeof makeChain>, sched: ReturnType<typeof makeSched>) {
  chain.setRange(1, 10)
  await sched.tick() // cold seed at 10
  chain.setRange(11, 14)
  await sched.tick() // window 10..14
}

afterEach(() => ChainTipWatcher.reset())

describe("ChainTipWatcher", () => {
  it("linear chain emits nothing (incl. cold start)", async () => {
    const { chain, sched, events } = setup()
    chain.setRange(1, 10)
    await sched.tick() // cold first fill
    chain.setRange(11, 12)
    await sched.tick()
    await sched.tick() // no-advance tick
    expect(events).toEqual([])
  })

  it("fork at depth 1 emits reorg with divergence at the tip", async () => {
    const { chain, sched, events } = setup()
    await warmTo(chain, sched)
    chain.rewriteFrom(14, 14, "b")
    await sched.tick()
    expect(events).toEqual([{ type: "reorg", divergence: 14 }])
    // window rebuilt on the new fork: next linear tick is quiet
    chain.setRange(15, 16, "b")
    await sched.tick()
    expect(events).toHaveLength(1)
  })

  it("fork at depth k emits reorg with the divergence point", async () => {
    const { chain, sched, events } = setup()
    await warmTo(chain, sched)
    chain.rewriteFrom(12, 14, "b")
    await sched.tick()
    expect(events).toEqual([{ type: "reorg", divergence: 12 }])
  })

  it("divergence beyond the window emits deep-reorg", async () => {
    const { chain, sched, events } = setup({ windowDepth: 4 })
    await warmTo(chain, sched) // window pruned to 11..14
    chain.rewriteFrom(2, 14, "b")
    await sched.tick()
    expect(events).toEqual([{ type: "deep-reorg" }])
    // reseeded on the new fork: next tick is quiet
    await sched.tick()
    expect(events).toHaveLength(1)
  })

  it("tip regression below the window floor emits deep-reorg", async () => {
    const { chain, sched, events } = setup()
    await warmTo(chain, sched)
    chain.rewriteFrom(3, 3, "b")
    await sched.tick()
    expect(events).toEqual([{ type: "deep-reorg" }])
  })

  it("tip regression within the window emits reorg above the surviving tip", async () => {
    const { chain, sched, events } = setup()
    await warmTo(chain, sched)
    chain.truncate(11)
    await sched.tick()
    expect(events).toEqual([{ type: "reorg", divergence: 12 }])
  })

  it("anchor regression input emits reorg with N, or deep-reorg without", async () => {
    const { chain, sched, events, watcher } = setup()
    await warmTo(chain, sched)
    watcher.reportAnchorRegression(11)
    expect(events).toEqual([{ type: "reorg", divergence: 11 }])
    watcher.reportAnchorRegression()
    expect(events).toEqual([{ type: "reorg", divergence: 11 }, { type: "deep-reorg" }])
  })

  it("frozen watcher emits nothing despite a fork, resumes on unfreeze", async () => {
    const { chain, sched, events, watcher } = setup()
    await warmTo(chain, sched)
    watcher.setFrozen(true)
    chain.rewriteFrom(12, 14, "b")
    await sched.tick()
    watcher.reportAnchorRegression(11)
    expect(events).toEqual([])
    watcher.setFrozen(false)
    await sched.tick()
    expect(events).toEqual([{ type: "reorg", divergence: 12 }])
  })

  it("stopped watcher emits nothing", async () => {
    const { chain, sched, events, watcher } = setup()
    await warmTo(chain, sched)
    watcher.stop()
    chain.rewriteFrom(12, 14, "b")
    await sched.tick()
    watcher.reportAnchorRegression(11)
    expect(events).toEqual([])
    expect(sched.hasTimer()).toBe(false)
  })

  it("start is idempotent", async () => {
    const { sched, watcher } = setup()
    watcher.start()
    watcher.start()
    expect(sched.setCalls()).toBe(1)
  })

  it("long-background gap backfills at most one window of headers", async () => {
    const { chain, sched, events } = setup() // windowDepth 8
    let headerCalls = 0
    const orig = chain.node.getBlockHeader
    chain.node.getBlockHeader = async (n: number) => {
      headerCalls++
      return orig(n)
    }
    await warmTo(chain, sched) // window 10..14
    const before = headerCalls
    chain.setRange(15, 1000)
    await sched.tick()
    expect(events).toEqual([])
    // walk-back match at 14 (1) + clamped backfill 993..1000 (8), not 986 headers
    expect(headerCalls - before).toBeLessThan(20)
    // window rebuilt at the tip: next linear tick is quiet
    chain.setRange(1001, 1002)
    await sched.tick()
    expect(events).toEqual([])
  })

  it("emits a chain-state snapshot every poll, including when nothing moved", async () => {
    const { chain, sched, events, watcher } = setup()
    const snapshots: number[] = []
    watcher.subscribeChainState((tips) => snapshots.push(tips.proposed.number))
    await warmTo(chain, sched)
    await sched.tick() // no advance
    expect(events).toEqual([])
    expect(snapshots).toEqual([10, 14, 14])
  })

  it("backfills the gap headers when the tip advances by more than one block", async () => {
    const { chain, sched, events } = setup({ windowDepth: 64 })
    await warmTo(chain, sched) // window 10..14
    const fetched: number[] = []
    const orig = chain.node.getBlockHeader
    chain.node.getBlockHeader = async (n: number) => {
      fetched.push(n)
      return orig(n)
    }
    chain.setRange(15, 20)
    await sched.tick()
    expect(events).toEqual([])
    // walk-back match at 14, then the skipped heights 15..19 (20 comes from the tips snapshot)
    expect(fetched).toEqual([14, 15, 16, 17, 18, 19])
  })

  it("backfill never descends below the proven tip", async () => {
    const { chain, sched } = setup({ windowDepth: 64 })
    await warmTo(chain, sched) // window 10..14
    chain.setProvenTip(990)
    const fetched: number[] = []
    const orig = chain.node.getBlockHeader
    chain.node.getBlockHeader = async (n: number) => {
      fetched.push(n)
      return orig(n)
    }
    chain.setRange(15, 1000)
    await sched.tick()
    // one window depth would reach back to 937; the proven tip stops it at 990
    expect(Math.min(...fetched.filter((n) => n > 14))).toBe(990)
  })

  it("derives the poll interval from the reported slot duration", async () => {
    const { sched } = setup({ derive: true, slotDurationSeconds: 36 })
    await Promise.resolve()
    await Promise.resolve()
    expect(sched.intervals().at(-1)).toBe(36_000)
  })

  it("floors an implausibly small slot duration rather than spinning", async () => {
    const { sched } = setup({ derive: true, slotDurationSeconds: 0.01 })
    await Promise.resolve()
    await Promise.resolve()
    expect(sched.intervals().at(-1)).toBe(1_000)
  })

  it("keeps the default interval and still polls when the slot-duration read fails", async () => {
    const { chain, sched, events } = setup({ derive: true, slotDurationSeconds: "throw" })
    await Promise.resolve()
    await Promise.resolve()
    expect(sched.intervals()).toEqual([10_000])
    await warmTo(chain, sched)
    chain.rewriteFrom(12, 14, "b")
    await sched.tick()
    expect(events).toEqual([{ type: "reorg", divergence: 12 }])
  })

  it("a throwing chain-state listener does not break other listeners", async () => {
    const { chain, sched, watcher } = setup()
    const seen: number[] = []
    watcher.subscribeChainState(() => {
      throw new Error("boom")
    })
    watcher.subscribeChainState((tips) => seen.push(tips.proposed.number))
    await warmTo(chain, sched)
    expect(seen).toEqual([10, 14])
  })

  it("a throwing listener does not break other listeners", async () => {
    const { chain, sched, watcher } = setup()
    await warmTo(chain, sched)
    const seen: ChainTipEvent[] = []
    watcher.subscribe(() => {
      throw new Error("boom")
    })
    watcher.subscribe((e) => seen.push(e))
    watcher.reportAnchorRegression(11)
    expect(seen).toEqual([{ type: "reorg", divergence: 11 }])
  })
})
