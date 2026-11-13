import { describe, expect, it } from "vitest"
import type { PublicClient } from "viem"
import { noTerms } from "../../../src/oxide/holdings/terms/none.js"
import { DAI_VAULT, MULTI_STEP } from "./holdingFixtures.js"

describe("noTerms", () => {
  it("values each unit as one unit of the token at every read", async () => {
    const { reader } = noTerms.bind({} as PublicClient, DAI_VAULT, MULTI_STEP)
    expect(
      await Promise.all([
        reader.previewDeposit(7n),
        reader.previewRedeem(8n),
        reader.convertToAssets(9n),
      ]),
    ).toEqual([7n, 8n, 9n])
  })

  it("reads a run's figure from the deposit moving in, and none moving out", async () => {
    const { ran } = noTerms.bind({} as PublicClient, DAI_VAULT, MULTI_STEP)
    const deposit = {
      txHash: `0x${"d0".repeat(32)}`,
      logIndex: 4,
      blockNumber: 9n,
      amount: 7n,
    } as const
    const client = {} as PublicClient
    expect([await ran(client, "in", deposit), await ran(client, "out", deposit)]).toEqual([
      7n,
      undefined,
    ])
  })
})
