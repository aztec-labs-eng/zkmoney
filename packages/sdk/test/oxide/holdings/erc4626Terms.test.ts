import { describe, expect, it } from "vitest"
import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  erc4626Abi,
  maxUint256,
} from "viem"
import type { PublicClient } from "viem"
import { erc4626Reader } from "../../../src/oxide/holdings/terms/erc4626.js"
import { VAULT } from "./holdingFixtures.js"

const HOLDER = `0x${"42".repeat(20)}` as const

/** A revert of `functionName` with `data`; no data is what a contract without the function gives. */
const reverted = (functionName: "maxDeposit" | "maxRedeem", data?: `0x${string}`) =>
  new ContractFunctionExecutionError(
    new ContractFunctionRevertedError({ abi: erc4626Abi, functionName, data }),
    { abi: erc4626Abi, functionName, args: [HOLDER], contractAddress: VAULT },
  )

const client = (read: (functionName: string) => unknown) =>
  ({
    readContract: async ({ functionName }: { functionName: string }) => read(functionName),
  } as unknown as PublicClient)

describe("erc4626Reader", () => {
  it("reads a vault's limits and rates", async () => {
    const vault = erc4626Reader(
      client((fn) => ({ maxDeposit: 1n, maxRedeem: 2n, convertToShares: 3n }[fn])),
      VAULT,
    )
    expect(await vault.maxDeposit(HOLDER)).toBe(1n)
    expect(await vault.maxRedeem(HOLDER)).toBe(2n)
    expect(await vault.convertToShares(10n)).toBe(3n)
  })

  it("reads a limit the vault does not have as unbounded, and fails on any other revert", async () => {
    const missing = erc4626Reader(
      client((fn) => {
        throw reverted(fn as "maxDeposit")
      }),
      VAULT,
    )
    expect(await missing.maxDeposit(HOLDER)).toBe(maxUint256)
    expect(await missing.maxRedeem(HOLDER)).toBe(maxUint256)

    const failing = erc4626Reader(
      client(() => {
        throw reverted("maxRedeem", "0xdeadbeef")
      }),
      VAULT,
    )
    await expect(failing.maxRedeem(HOLDER)).rejects.toThrow(ContractFunctionExecutionError)
  })
})
