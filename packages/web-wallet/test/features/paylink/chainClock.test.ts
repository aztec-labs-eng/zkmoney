// @vitest-environment node
/** The page's chain clock: a subscriber gets a value once a read lands, and polls stop with it. */
import { describe, expect, it } from "vitest"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { createPace } from "@obsidion/core/cadence"
import { memoryStore, queries } from "@obsidion/front-core"
import { chainClocks } from "../../../src/features/paylink/chainClock"

const TIP = { block: 31, seconds: 1_794_004_842 }

/** A node at `TIP` whose header reads wait for `release` while `held`. */
function fakeNode() {
  const node = {
    held: false,
    blockReads: 0,
    waiting: [] as (() => void)[],
    release() {
      for (const done of node.waiting.splice(0)) done()
    },
    async getBlockNumber() {
      node.blockReads++
      return TIP.block
    },
    async getBlockData() {
      if (node.held) await new Promise<void>((resolve) => node.waiting.push(resolve))
      return {
        header: { globalVariables: { blockNumber: TIP.block, timestamp: BigInt(TIP.seconds) } },
      }
    },
  }
  return node
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Signalled, as in a test world: a poll reads only on a wake. */
function clockOf(node: ReturnType<typeof fakeNode>, now = () => Date.now()) {
  const pace = createPace({ signalled: true })
  const query = queries({ pace, visible: memoryStore(true).readonly, now })
  return { pace, clock: chainClocks(query)(node as unknown as AztecNode) }
}

describe("chainClocks", () => {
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

    expect(clock.get()).toBe(TIP.seconds)
    offNext()
  })

  it("withholds the last tip from a subscriber after a gap until its read lands", async () => {
    let now = 1_000_000
    const node = fakeNode()
    const { clock } = clockOf(node, () => now)
    const off = clock.subscribe(() => {})
    await settle()
    expect(clock.get()).toBe(TIP.seconds)
    off()

    now += 60_000
    node.held = true
    const offAgain = clock.subscribe(() => {})
    expect(clock.get()).toBeUndefined()
    node.release()
    await settle()
    expect(clock.get()).toBe(TIP.seconds)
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
