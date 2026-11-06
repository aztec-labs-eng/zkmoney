// @vitest-environment node
/** The page's chain clock: a watch keeps a value once a read lands. */
import { describe, expect, it } from "vitest"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { createPace } from "@obsidion/core/cadence"
import { chainClocks } from "../../../src/features/paylink/chainClock"

const TIP = { block: 31, seconds: 1_794_004_842 }

/** A node whose first header read waits for `release`; later reads answer at once. */
function slowFirstHeader() {
  let release = () => {}
  const first = new Promise<void>((resolve) => (release = resolve))
  let headers = 0
  const node = {
    getBlockNumber: async () => TIP.block,
    getBlockData: async () => {
      if (headers++ === 0) await first
      return {
        header: { globalVariables: { blockNumber: TIP.block, timestamp: BigInt(TIP.seconds) } },
      }
    },
  } as unknown as AztecNode
  return { node, release }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("chainClocks", () => {
  it("reads again for a watch that starts while an earlier read is still out", async () => {
    // Signalled, as in a test world: a poll reads only on a wake, and none comes here.
    const pace = createPace({ signalled: true })
    const { node, release } = slowFirstHeader()
    const clock = chainClocks(pace)(node)

    const offFirst = clock.subscribe(() => {})
    await settle()
    // The view that read the value leaves as it lands, and the next one opens: the clock goes
    // unwatched and is watched again before the read in flight has returned.
    let offNext = () => {}
    const swap = clock.subscribe(() => {
      if (clock.get() === undefined) return
      swap()
      offFirst()
      offNext = clock.subscribe(() => {})
    })
    release()
    await settle()

    expect(clock.get()).toBe(TIP.seconds)
    offNext()
  })
})
