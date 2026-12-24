import { describe, expect, it } from "vitest"
import { assertFundersPay } from "../scripts/lib/sandboxClaimFpc.js"

const FPC = `0x${"0a".repeat(32)}`
const EARLIER = `0x${"0b".repeat(32)}`
const FUNDERS = { fpcFunderFeePool: `0x${"01".repeat(20)}`, relayFunder: `0x${"02".repeat(20)}` }

/** An L1 whose funders name the FPC each pays. */
const l1 = (pays: { L2_BENEFICIARY: string; APP: string }) =>
  ({
    readContract: async ({ functionName }: { functionName: keyof typeof pays }) =>
      pays[functionName],
  } as never)

describe("the funders a sandbox reuses", () => {
  it("are taken when both pay its ClaimFPC", async () => {
    await expect(
      assertFundersPay(l1({ L2_BENEFICIARY: FPC, APP: FPC }), FPC, FUNDERS),
    ).resolves.toBeUndefined()
  })

  it.each([
    ["fpcFunderFeePool", { L2_BENEFICIARY: EARLIER, APP: FPC }],
    ["relayFunder", { L2_BENEFICIARY: FPC, APP: EARLIER }],
  ])("are refused when the %s pays an earlier one", async (funder, pays) => {
    await expect(assertFundersPay(l1(pays), FPC, FUNDERS)).rejects.toThrow(
      `the supplied ${funder} pays ${EARLIER}`,
    )
  })
})
