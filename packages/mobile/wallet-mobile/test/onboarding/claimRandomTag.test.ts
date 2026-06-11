import { describe, it, expect, vi } from "vitest"
import { claimRandomTag, resolveAvailableTag } from "../../src/onboarding/claimRandomTag"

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

describe("resolveAvailableTag", () => {
  it("keeps the preferred tag when it is available", async () => {
    const isTaken = vi.fn(async () => false)
    const tag = await resolveAvailableTag({
      preferredTag: "honk-goose",
      isTaken,
      generateTag: () => "fresh-one",
    })
    expect(tag).toBe("honk-goose")
    expect(isTaken).toHaveBeenCalledTimes(1)
  })

  it("swaps to a freshly generated tag when the preferred one is taken", async () => {
    const isTaken = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const generateTag = vi.fn().mockReturnValueOnce("second-try")
    const tag = await resolveAvailableTag({ preferredTag: "first-try", isTaken, generateTag })
    expect(tag).toBe("second-try")
    expect(isTaken).toHaveBeenNthCalledWith(2, "second-try")
  })

  it("falls back to the current candidate when the probe fails (claim is authoritative)", async () => {
    const isTaken = vi.fn(async () => {
      throw new Error("network down")
    })
    const tag = await resolveAvailableTag({
      preferredTag: "honk-goose",
      isTaken,
      generateTag: () => "fresh-one",
    })
    expect(tag).toBe("honk-goose")
  })

  it("returns the last candidate when every attempt is taken", async () => {
    const isTaken = vi.fn(async () => true)
    const tag = await resolveAvailableTag({
      preferredTag: "a-b",
      isTaken,
      generateTag: () => "c-d",
      maxAttempts: 3,
    })
    expect(tag).toBe("c-d")
    expect(isTaken).toHaveBeenCalledTimes(3)
  })
})
