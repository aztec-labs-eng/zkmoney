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
})
