import { describe, expect, it, vi } from "vitest"
import type { PublicClient } from "viem"

import { createGasGate } from "../src/gasGate.js"

const CEILING = 10_000_000_000n // 10 gwei

/** A chain whose latest block reports `baseFee`, or throws when it is an Error. */
function fakeClient(baseFee: bigint | null | Error) {
  const getBlock = vi.fn(async () => {
    if (baseFee instanceof Error) throw baseFee
    return { baseFeePerGas: baseFee }
  })
  return { client: { getBlock } as unknown as PublicClient, getBlock }
}

const gateFor = (baseFee: bigint | null | Error, ceilingWei = CEILING, now?: () => number) => {
  const { client, getBlock } = fakeClient(baseFee)
  return { gate: createGasGate({ publicClient: client, ceilingWei, retryAfterSec: 300, now }), getBlock }
}

describe("gas gate", () => {
  it("admits a base fee at or under the ceiling", async () => {
    const { gate } = gateFor(CEILING)
    await expect(gate.assertUnderCeiling()).resolves.toBeUndefined()
    expect(await gate.isUnderCeiling()).toBe(true)
  })

  it("refuses over the ceiling with a retryable, machine-readable 503", async () => {
    const { gate } = gateFor(CEILING + 1n)
    await expect(gate.assertUnderCeiling()).rejects.toMatchObject({
      status: 503,
      options: { details: { reason: "gas_too_high" }, retryAfterSec: 300 },
    })
    expect(await gate.isUnderCeiling()).toBe(false)
  })

  it("fails CLOSED when the base fee cannot be read — a fund gate must not fail open", async () => {
    const thrown = gateFor(new Error("rpc down"))
    await expect(thrown.gate.assertUnderCeiling()).rejects.toMatchObject({ status: 503 })
    expect(await thrown.gate.isUnderCeiling()).toBe(false)

    // A pre-EIP-1559 / absent base fee is equally unreadable, not "free".
    const absent = gateFor(null)
    await expect(absent.gate.assertUnderCeiling()).rejects.toMatchObject({ status: 503 })
    expect(await absent.gate.isUnderCeiling()).toBe(false)
  })

  it("is inert when disabled, without touching the chain at all", async () => {
    const { gate, getBlock } = gateFor(CEILING * 100n, 0n)
    await expect(gate.assertUnderCeiling()).resolves.toBeUndefined()
    expect(await gate.isUnderCeiling()).toBe(true)
    expect(getBlock).not.toHaveBeenCalled()
  })

  it("shares one read across a burst, then follows the chain once the cache lapses", async () => {
    let clock = 1_000_000
    const { gate, getBlock } = gateFor(CEILING, CEILING, () => clock)
    await gate.isUnderCeiling()
    await gate.isUnderCeiling()
    await gate.assertUnderCeiling()
    expect(getBlock).toHaveBeenCalledTimes(1)

    clock += 5_000
    await gate.isUnderCeiling()
    expect(getBlock).toHaveBeenCalledTimes(2)
  })
})
