import { describe, it, expect, vi } from "vitest"
import { claimRandomTag } from "../../src/onboarding/claimRandomTag"

describe("claimRandomTag", () => {
  it("claims the preferred tag when available", async () => {
    const register = vi.fn(async (tag: string) => ({ status: "registered" as const, tag }))
    const result = await claimRandomTag({
      preferredTag: "honk-goose",
      register,
      generateTag: () => "fresh-one",
    })
    expect(result).toEqual({ status: "registered", tag: "honk-goose" })
    expect(register).toHaveBeenCalledTimes(1)
    expect(register).toHaveBeenCalledWith("honk-goose")
  })

  it("falls back to freshly generated tags when the preferred one is taken", async () => {
    const register = vi
      .fn()
      .mockResolvedValueOnce({ status: "taken" })
      .mockResolvedValueOnce({ status: "taken" })
      .mockResolvedValueOnce({ status: "registered", tag: "third-try" })
    const generateTag = vi.fn().mockReturnValueOnce("second-try").mockReturnValueOnce("third-try")
    const result = await claimRandomTag({ preferredTag: "first-try", register, generateTag })
    expect(result).toEqual({ status: "registered", tag: "third-try" })
    expect(register).toHaveBeenNthCalledWith(2, "second-try")
    expect(register).toHaveBeenNthCalledWith(3, "third-try")
  })

  it("gives up after maxAttempts taken tags", async () => {
    const register = vi.fn(async () => ({ status: "taken" as const }))
    const result = await claimRandomTag({
      preferredTag: "a-b",
      register,
      generateTag: () => "c-d",
      maxAttempts: 3,
    })
    expect(result).toEqual({ status: "exhausted" })
    expect(register).toHaveBeenCalledTimes(3)
  })

  it("propagates register errors to the caller", async () => {
    const register = vi.fn(async () => {
      throw new Error("network down")
    })
    await expect(
      claimRandomTag({ preferredTag: "a-b", register, generateTag: () => "c-d" }),
    ).rejects.toThrow("network down")
  })
})
