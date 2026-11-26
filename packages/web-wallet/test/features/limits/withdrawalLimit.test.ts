/** The words for the per-withdrawal limit, and the throw the gateways carry them in. */
import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import {
  assertWithinWithdrawalLimit,
  sendLimitError,
  withdrawalLimitRefusal,
} from "@obsidion/wallet-features/limits/withdrawalLimit"
import { LIMIT, LIMIT_USD } from "../../support/publicLimit"

const LIMIT_ATOMIC = parseUnits(String(LIMIT), 18)
/** The source portal's `TX_AMOUNT_CAP()`, as the oxide deployments set it. */
const CAP = parseUnits("5166", 18)

describe("assertWithinWithdrawalLimit", () => {
  it("throws the refusal for the subject over the limit, and nothing within it", () => {
    expect(() => assertWithinWithdrawalLimit(LIMIT_ATOMIC, CAP)).not.toThrow()
    expect(() => assertWithinWithdrawalLimit(LIMIT_ATOMIC + 1n, CAP)).toThrow(
      withdrawalLimitRefusal("public", "withdrawal"),
    )
    expect(() => assertWithinWithdrawalLimit(LIMIT_ATOMIC + 1n, CAP, "link")).toThrow(
      withdrawalLimitRefusal("public", "link"),
    )
  })

  it("never names the protocol ceiling as a figure", () => {
    for (const subject of ["withdrawal", "link"] as const) {
      expect(withdrawalLimitRefusal("protocol", subject)).not.toMatch(/\d/)
    }
  })
})

describe("sendLimitError", () => {
  it(`admits ${LIMIT_USD} and refuses one atomic unit more`, () => {
    expect(sendLimitError(LIMIT_ATOMIC)).toBeUndefined()
    expect(sendLimitError(LIMIT_ATOMIC + 1n)).toBeDefined()
    expect(sendLimitError(parseUnits(String(LIMIT), 6) + 1n, 6)).toBeDefined()
  })
})
