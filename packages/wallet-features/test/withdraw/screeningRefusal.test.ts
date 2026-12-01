import { describe, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import { screeningRefusal } from "../../src/withdraw/screeningRefusal"

describe("screeningRefusal", () => {
  it("offers to confirm again for a screen Predicate couldn't answer, however the failure wraps it", () => {
    const confirm = vi.fn()
    const unanswered = new WalletError("screening.unavailable", "test")
    const notice = {
      title: expect.any(String),
      message: expect.any(String),
      retry: { label: expect.any(String), run: confirm },
    }
    expect(screeningRefusal(unanswered, confirm)).toEqual(notice)
    expect(screeningRefusal(new Error("send failed", { cause: unanswered }), confirm)).toEqual(
      notice,
    )
  })

  it("leaves every other failure to the screen's own report", () => {
    expect(screeningRefusal(new WalletError("withdrawal.failed", "test"), vi.fn())).toBeUndefined()
    expect(screeningRefusal(new Error("Address is sanctioned"), vi.fn())).toBeUndefined()
  })
})
