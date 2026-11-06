import { describe, expect, it } from "vitest"
import type { HoldingAdapters } from "@obsidion/sdk"
import { readyHolding } from "../../../src/core/services/holdings/listHoldings"
import { sdkMoveRoutes } from "../../../src/core/services/moves/sdkMoveRoutes"
import type { MovesL1 } from "../../../src/core/services/moves/sdkMoveRoutes"
import { DAI, harness } from "./fixtures"

/** Adapters that count their binds; the terms bind fails while `failing`. */
function countingAdapters() {
  const binds = { terms: 0, conversions: 0 }
  const state = { failing: false }
  const adapters: HoldingAdapters = {
    conversions: {
      None: {
        kind: "None",
        bind: async () => {
          binds.conversions++
          return {
            steps: () => [],
            quote: async (_d, amount) => ({ out: amount, fee: 0n, minOut: amount }),
          }
        },
      },
    },
    terms: {
      erc4626: {
        kind: "erc4626",
        bind: async () => {
          binds.terms++
          if (state.failing) throw new Error("vault unreachable")
          const same = async (amount: bigint) => amount
          return {
            asset: DAI,
            reader: {
              maxDeposit: same,
              maxRedeem: same,
              convertToShares: same,
              convertToAssets: same,
            },
            steps: () => [],
          }
        },
      },
    },
  }
  return { adapters, binds, state }
}

const l1 = { getChainId: async () => 1 } as unknown as MovesL1

/** An L1 that counts its contract reads; `symbol` fails while `failing`. */
function countingL1() {
  const reads = { count: 0 }
  const state = { failing: false }
  const down = new Error("rpc down")
  const client = {
    getChainId: async () => 1,
    readContract: async ({ functionName }: { functionName: string }) => {
      reads.count++
      if (state.failing && functionName === "symbol") throw down
      return functionName === "symbol" ? "DAI" : 18
    },
  } as unknown as MovesL1
  return { client, reads, state, down }
}

describe("sdkMoveRoutes", () => {
  it("binds a holding's route once, and again after a bind that failed", async () => {
    const { adapters, binds, state } = countingAdapters()
    const holding = readyHolding(harness().deps.listed, "fea-vault-mock")
    const routes = sdkMoveRoutes(l1, { chainId: 1n })

    const first = await routes.read(holding, adapters)
    expect(await routes.read(holding, adapters)).toBe(first)
    expect(binds).toEqual({ terms: 1, conversions: 1 })

    state.failing = true
    const failing = sdkMoveRoutes(l1, { chainId: 1n })
    await expect(failing.read(holding, adapters)).rejects.toMatchObject({
      code: "holding.unsupported",
    })
    state.failing = false
    expect((await failing.read(holding, adapters)).deployment.held.asset).toBe(DAI)
    expect(binds.terms).toBe(3)
  })

  it("reads a token's facts once, and again after a read that failed", async () => {
    const { client, reads, state, down } = countingL1()
    const routes = sdkMoveRoutes(client, { chainId: 1n })
    state.failing = true
    await expect(routes.token(DAI)).rejects.toBe(down)
    state.failing = false
    expect(await routes.token(DAI)).toEqual({ symbol: "DAI", decimals: 18 })
    expect(await routes.token(DAI.toLowerCase() as typeof DAI)).toEqual({
      symbol: "DAI",
      decimals: 18,
    })
    expect(reads.count).toBe(4)
    const holding = readyHolding(harness().deps.listed, "fea-vault-mock")
    expect(await routes.wrapsNative(holding)).toBe(false)
    expect(reads.count).toBe(4)
  })
})
