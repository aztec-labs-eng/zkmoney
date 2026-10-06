import { describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import { SHARE } from "../../../src/core/services/savings/savingsMath"
import { readSavingsPosition } from "../../../src/core/services/savings/savingsPosition"

const VAULT = "0x00000000000000000000000000000000000000cc" as Address

/** A vault whose share is worth 1.07 assets and that publishes no rate, as staging's mock vault would at that price. */
function vault() {
  return {
    readContract: vi.fn(
      async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
        if (functionName === "convertToAssets") return ((args![0] as bigint) * 107n) / 100n
        throw new Error("execution reverted")
      },
    ),
  }
}

describe("readSavingsPosition", () => {
  it("values the shares and reads the share price at a price other than one", async () => {
    const position = await readSavingsPosition(vault() as never, VAULT, 200n * SHARE, 9)
    expect(position).toEqual({
      shares: 200n * SHARE,
      value: 214n * SHARE,
      sharePrice: (107n * SHARE) / 100n,
      readAt: 9,
    })
  })
})
