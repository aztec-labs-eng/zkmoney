// @vitest-environment node
/** When the withdraw screen offers a scan beside its limit notice. */
import { expect, it } from "vitest"
import { selectWithdrawalOffer } from "../../src/verified/withdrawalOffer"

const offered = {
  direct: true,
  standing: { kind: "none" as const },
  confirmed: true,
  raisesWithdrawal: true,
}
const validUntil = 1

it("offers a scan that raises the limit of a direct withdrawal", () => {
  expect(selectWithdrawalOffer(offered)).toBe(true)
})

it.each([
  ["a route that is not direct", { direct: false }],
  [
    "a credential that ends soon, which lifts the limit already",
    { standing: { kind: "renew" as const, validUntil } },
  ],
  ["a held credential", { standing: { kind: "valid" as const, validUntil } }],
  ["a credential whose read is out or failed", { confirmed: false }],
  ["a limit a credential would not raise", { raisesWithdrawal: false }],
])("offers none for %s", (_case, over) => {
  expect(selectWithdrawalOffer({ ...offered, ...over })).toBe(false)
})
