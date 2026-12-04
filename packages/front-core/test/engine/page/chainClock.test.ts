// @vitest-environment node
/** The page's chain clock: a subscriber gets a value once a read lands, and polls stop with it. */
import { describe, expect, it } from "vitest"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { createPace } from "@obsidion/core/cadence"
import { chainClock, chainLead, chainSeconds } from "../../../src/engine/page/chainClock"
import { queries } from "../../../src/engine/runtime/query"
import { fixed } from "../../../src/engine/runtime/service"
import { memoryStore } from "../../../src/engine/store/store"

const TIP = { block: 31, seconds: 1_794_004_842 }

/** A node at `tip` whose reads wait for `release` while `held`, and fail while `down`. */
function fakeNode() {
  const node = {
    tip: TIP,
    held: false,
    down: false,
    blockReads: 0,
    waiting: [] as (() => void)[],
    release() {
      for (const done of node.waiting.splice(0)) done()
    },
    async getBlockNumber() {
      node.blockReads++
      if (node.held) await new Promise<void>((resolve) => node.waiting.push(resolve))
      if (node.down) throw new Error("node down")
      return node.tip.block
    },
    async getBlockData() {
      const { block, seconds } = node.tip
      return { header: { globalVariables: { blockNumber: block, timestamp: BigInt(seconds) } } }
    },
  }
  return node
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Signalled, as in a test world: a poll reads only on a wake. */
function clockOf(node: ReturnType<typeof fakeNode>, now = () => Date.now()) {
  const pace = createPace({ signalled: true })
  const query = queries({ pace, visible: memoryStore(true).readonly, now })
  const wallet = fixed("wallet", { node: node as unknown as AztecNode })
  return { pace, clock: chainClock(query, wallet, now) }
}

describe("chainClock", () => {
  it("reads again for a subscriber that arrives while an earlier read is still out", async () => {
    const node = fakeNode()
    node.held = true
    const { clock } = clockOf(node)

    const offFirst = clock.subscribe(() => {})
    await settle()
    // The view that read the value leaves as it lands, and the next one opens: the clock goes
    // unsubscribed and is subscribed again before the read in flight has returned.
    let offNext = () => {}
    const swap = clock.subscribe(() => {
      if (clock.get() === undefined) return
      swap()
      offFirst()
      offNext = clock.subscribe(() => {})
    })
    node.held = false
    node.release()
    await settle()

    expect(chainSeconds(clock.get())).toBe(TIP.seconds)
    offNext()
  })

  it("starts a read of its own for a subscriber that arrives while an earlier read is out", async () => {
    const node = fakeNode()
    node.held = true
    const { clock } = clockOf(node)
    const off = clock.subscribe(() => {})
    await settle()
    off()
    const offAgain = clock.subscribe(() => {})
    await settle()
    expect(node.blockReads).toBe(2)

    node.held = false
    node.waiting.shift()?.()
    await settle()
    expect(clock.get()).toBeUndefined()
    node.release()
    await settle()
    expect(chainSeconds(clock.get())).toBe(TIP.seconds)
    offAgain()
  })

  it.each([
    ["a read in flight", { held: true, down: false }],
    ["a failed read", { held: false, down: true }],
  ])("withholds the last tip from a subscriber after a gap, through %s", async (_, after) => {
    let now = 1_000_000
    const node = fakeNode()
    const { pace, clock } = clockOf(node, () => now)
    const off = clock.subscribe(() => {})
    await settle()
    expect(chainSeconds(clock.get())).toBe(TIP.seconds)
    off()

    now += 60_000
    Object.assign(node, after)
    const offAgain = clock.subscribe(() => {})
    await settle()
    expect(clock.get()).toBeUndefined()
    // The next read succeeds: the one held, or the poll after the failure.
    Object.assign(node, { down: false })
    node.release()
    pace.wake()
    await settle()
    expect(chainSeconds(clock.get())).toBe(TIP.seconds)
    offAgain()
  })

  it.each([
    ["a read in flight", { held: true, down: false }],
    ["a failed read", { held: false, down: true }],
  ])(
    "withholds a fresh tip from a new subscriber until its own read lands, through %s",
    async (_, after) => {
      const next = { block: TIP.block + 1, seconds: TIP.seconds + 36 }
      const node = fakeNode()
      const { pace, clock } = clockOf(node, () => 1_000_000)
      const off = clock.subscribe(() => {})
      await settle()
      off()

      Object.assign(node, after, { tip: next })
      const offAgain = clock.subscribe(() => {})
      await settle()
      expect(clock.get()).toBeUndefined()
      Object.assign(node, { down: false })
      node.release()
      pace.wake()
      await settle()
      expect(chainSeconds(clock.get())).toBe(next.seconds)
      offAgain()
    },
  )

  it("withholds the tip once a poll fails, until a read lands", async () => {
    const node = fakeNode()
    const { pace, clock } = clockOf(node)
    const off = clock.subscribe(() => {})
    await settle()
    expect(chainSeconds(clock.get())).toBe(TIP.seconds)
    node.down = true
    pace.wake()
    await settle()
    expect(clock.get()).toBeUndefined()
    node.down = false
    pace.wake()
    await settle()
    expect(chainSeconds(clock.get())).toBe(TIP.seconds)
    off()
  })

  it("measures how far a landing block leads the device clock, never on a subscription's first block", async () => {
    const next = { block: TIP.block + 1, seconds: TIP.seconds + 36 }
    let now = TIP.seconds * 1000
    const node = fakeNode()
    const { pace, clock } = clockOf(node, () => now)
    const off = clock.subscribe(() => {})
    await settle()
    expect(chainLead(clock.get())).toBeUndefined()

    node.tip = next
    now = (next.seconds - 2) * 1000
    pace.wake()
    await settle()
    expect(clock.get()).toEqual({ seconds: next.seconds, lead: 2 })
    off()

    // The first block a later subscription reads may have landed a slot ago.
    node.tip = { block: next.block + 1, seconds: next.seconds + 36 }
    now += 600_000
    const offAgain = clock.subscribe(() => {})
    await settle()
    expect(clock.get()).toEqual({ seconds: next.seconds + 36, lead: undefined })
    offAgain()
  })

  it("polls the node while subscribed and stops when the last subscriber leaves", async () => {
    const node = fakeNode()
    const { pace, clock } = clockOf(node)
    const off = clock.subscribe(() => {})
    await settle()
    pace.wake()
    await settle()
    expect(node.blockReads).toBe(2)

    off()
    pace.wake()
    await settle()
    expect(node.blockReads).toBe(2)
  })
})
