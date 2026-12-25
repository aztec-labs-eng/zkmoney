/** Which withdrawal record is this browser's own cash-out of a link. */
import { describe, expect, it } from "vitest"
import { withdrawalRecord, type WithdrawalBurnFields } from "@obsidion/front-core/headless"
import { selectLinkWithdrawal } from "../../src/paylink/linkWithdrawal"

const rec = (extra: Partial<WithdrawalBurnFields>) =>
  withdrawalRecord({ paylinkId: "link", phase: "done", ...extra } as WithdrawalBurnFields)

describe("selectLinkWithdrawal", () => {
  it("finds the cash-out of the link", () => {
    const own = rec({ phase: "submitting" })
    expect(selectLinkWithdrawal([rec({ paylinkId: "other" }), own], "link")).toBe(own)
  })

  it.each<[string, Partial<WithdrawalBurnFields>]>([
    ["a failed cash-out, which leaves the link to claim again", { phase: "failed" }],
    ["a registration burn the link paid", { intent: "registration" }],
    ["another link's cash-out", { paylinkId: "other" }],
    ["a withdrawal of no link", { paylinkId: undefined }],
  ])("skips %s", (_, extra) => {
    expect(selectLinkWithdrawal([rec(extra)], "link")).toBeUndefined()
  })
})
