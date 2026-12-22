// @vitest-environment node
import { describe, expect, it } from "vitest"
import { withdrawalFailureText } from "../../src/withdraw/withdrawalFailure"

describe("withdrawalFailureText", () => {
  it("words a backup funding whose hash was not saved as the fallback code a row saved before", () => {
    const before = withdrawalFailureText({
      failure: {
        code: "withdrawal.failed",
        detail: "backup rotation: the funding's hash was not saved",
      },
    })
    expect(before).toBeDefined()
    expect(
      withdrawalFailureText({
        failure: {
          code: "backupPasskey.fundingUnsaved",
          detail: "the funding's hash was not saved",
        },
      }),
    ).toBe(before)
  })
})
