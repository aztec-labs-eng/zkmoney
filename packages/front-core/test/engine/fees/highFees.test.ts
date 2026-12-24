// @vitest-environment node
/** Home's fee read polls only while a notice subscribes. */
import { describe, expect, it } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { Network } from "@obsidion/core/constants"
import { queries } from "../../../src/engine/runtime/query"
import { memoryStore } from "../../../src/engine/store/store"
import { highFees } from "../../../src/engine/fees/highFees"

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function feesOver(network: Network, getGasPrice: () => Promise<bigint>) {
  const pace = createPace({ signalled: true })
  const fees = highFees(
    queries({ pace, visible: memoryStore(true).readonly, now: () => Date.now() }),
    { network, publicClient: () => ({ getGasPrice }) },
  )
  return { fees, pace }
}

describe("highFees", () => {
  it("reads the gas price on each poll while subscribed, and stops when the last subscriber leaves", async () => {
    let reads = 0
    const { fees, pace } = feesOver(Network.MAINNET, async () => BigInt(++reads))
    const off = fees.gasPrice.subscribe(() => {})
    await settle()
    pace.wake()
    await settle()
    expect(fees.gasPrice.get()).toEqual({ status: "ready", value: 2n, refreshing: false })

    off()
    pace.wake()
    await settle()
    expect(reads).toBe(2)
  })

  it("never reads the sandbox's gas price", async () => {
    let reads = 0
    const { fees, pace } = feesOver(Network.SANDBOX, async () => BigInt(++reads))
    const off = fees.gasPrice.subscribe(() => {})
    pace.wake()
    await settle()
    off()
    expect(reads).toBe(0)
  })
})
