import { describe, expect, it } from "vitest"

import type { FeeFloors, GasCaps } from "../src/config.js"
import { computeL1Fees, createBundlerWalletClient } from "../src/clients.js"
import { privateKeyToAccount } from "viem/accounts"

const GWEI = 1_000_000_000n

const caps: GasCaps = {
  maxVerificationGasLimit: 500_000n,
  maxCallGasLimit: 1_000_000n,
  maxPreVerificationGas: 500_000n,
  maxFeePerGas: 200n * GWEI,
  maxPriorityFeePerGas: 20n * GWEI,
}

const floors: FeeFloors = {
  tipFloorWei: 2n * GWEI,
  baseFeeMultiplierPct: 300n,
  userOpTipFloorWei: 1n * GWEI,
  userOpMaxFeeFloorWei: 2n * GWEI,
}

describe("computeL1Fees", () => {
  it("prices tip at the floor and maxFee at baseFee×mult + tip", () => {
    const fees = computeL1Fees(1n * GWEI, floors, caps)
    expect(fees.maxPriorityFeePerGas).toBe(2n * GWEI)
    expect(fees.maxFeePerGas).toBe(3n * GWEI + 2n * GWEI)
  })

  it("clamps maxFee to the cap under extreme base fees", () => {
    const fees = computeL1Fees(100n * GWEI, floors, caps)
    expect(fees.maxFeePerGas).toBe(caps.maxFeePerGas)
  })

  it("clamps the tip floor to the tip cap and keeps maxFee ≥ tip", () => {
    const highFloor: FeeFloors = { ...floors, tipFloorWei: 50n * GWEI, baseFeeMultiplierPct: 0n }
    const fees = computeL1Fees(0n, highFloor, caps)
    expect(fees.maxPriorityFeePerGas).toBe(caps.maxPriorityFeePerGas)
    expect(fees.maxFeePerGas).toBe(caps.maxPriorityFeePerGas)
  })
})

describe("createBundlerWalletClient fee estimator", () => {
  const account = privateKeyToAccount(`0x${"11".repeat(32)}`)

  it("routes eip1559 estimation through the floor formula", async () => {
    const client = createBundlerWalletClient(account, "http://localhost:0", 31337n, floors, caps)
    const estimate = await client.chain?.fees?.estimateFeesPerGas?.({
      block: { baseFeePerGas: 1n * GWEI } as never,
      client: client as never,
      multiply: (x: bigint) => x,
      type: "eip1559",
      request: undefined,
    })
    expect(estimate).toEqual({ maxFeePerGas: 5n * GWEI, maxPriorityFeePerGas: 2n * GWEI })
  })

  it("falls back to viem's default when the block has no base fee or the tx is legacy", async () => {
    const client = createBundlerWalletClient(account, "http://localhost:0", 31337n, floors, caps)
    const args = {
      block: { baseFeePerGas: null } as never,
      client: client as never,
      multiply: (x: bigint) => x,
      request: undefined,
    }
    expect(await client.chain?.fees?.estimateFeesPerGas?.({ ...args, type: "eip1559" })).toBeNull()
    expect(
      await client.chain?.fees?.estimateFeesPerGas?.({
        ...args,
        block: { baseFeePerGas: 1n * GWEI } as never,
        type: "legacy",
      }),
    ).toBeNull()
  })

  it("never mutates the stock chain singleton", async () => {
    const { foundry } = await import("viem/chains")
    createBundlerWalletClient(account, "http://localhost:0", 31337n, floors, caps)
    expect(foundry.fees?.estimateFeesPerGas).toBeUndefined()
  })
})
