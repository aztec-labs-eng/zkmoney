/** Which withdrawal record is this browser's own cash-out of a link. */
import { describe, expect, it } from "vitest"
import type { WithdrawalRecord } from "@obsidion/front-core/headless"
import { selectLinkWithdrawal, withdrawalDestination } from "../../src/paylink/linkWithdrawal"

const rec = (extra: Partial<WithdrawalRecord>) =>
  ({ paylinkId: "link", phase: "done", ...extra } as WithdrawalRecord)

describe("selectLinkWithdrawal", () => {
  it("finds the cash-out of the link", () => {
    const own = rec({ phase: "submitting" })
    expect(selectLinkWithdrawal([rec({ paylinkId: "other" }), own], "link")).toBe(own)
  })

  it.each<[string, Partial<WithdrawalRecord>]>([
    ["a failed cash-out, which leaves the link to claim again", { phase: "failed" }],
    ["a registration burn the link paid", { intent: "registration" }],
    ["another link's cash-out", { paylinkId: "other" }],
    ["a withdrawal of no link", { paylinkId: undefined }],
  ])("skips %s", (_, extra) => {
    expect(selectLinkWithdrawal([rec(extra)], "link")).toBeUndefined()
  })
})

describe("withdrawalDestination", () => {
  const bridgeOut = { chainId: 8453, chainName: "Base" } as WithdrawalRecord["bridgeOut"]

  it("is the recipient on the bridge-out's destination chain", () => {
    expect(withdrawalDestination(rec({ recipient: "0xr", bridgeOut }))).toEqual({
      recipient: "0xr",
      bridgeOut,
    })
  })

  it("is the L1 recovery target once a cash-out is recovered", () => {
    expect(
      withdrawalDestination(
        rec({ phase: "recovered", recipient: "0xr", recoveryTarget: "0xt", bridgeOut }),
      ),
    ).toEqual({ recipient: "0xt" })
  })
})
