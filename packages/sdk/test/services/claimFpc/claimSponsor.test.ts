import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  NeedsUserTap,
  assertUserTap,
  authorizeSponsoredBatch,
} from "../../../src/services/claimFpc/claimSponsor.js"

describe("the tap guard", () => {
  it("refuses a background signature before the signer is reached", async () => {
    const createAuthWit = vi.fn()
    const signing = authorizeSponsoredBatch(
      {} as never,
      {} as never,
      {} as never,
      AztecAddress.fromBigIntUnsafe(1n),
      { createAuthWit },
      [Fr.random()],
      {} as never,
      "background",
    )
    await expect(signing).rejects.toBeInstanceOf(NeedsUserTap)
    await expect(signing).rejects.toMatchObject({ code: "needs-user-tap" })
    expect(createAuthWit).not.toHaveBeenCalled()
  })

  it("lets a tap through", () => {
    expect(() => assertUserTap("tap")).not.toThrow()
    expect(() => assertUserTap("background")).toThrow(NeedsUserTap)
  })
})
