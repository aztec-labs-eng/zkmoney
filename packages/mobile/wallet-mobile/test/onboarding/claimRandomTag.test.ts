import { describe, it, expect, vi } from "vitest"
import { normalizeTag } from "@obsidion/front-core"
import { generate } from "random-words"

// Wraps the real generator so deterministic cases stub per-call while the raw-form case keeps
// genuine output.
vi.mock("random-words", async (importOriginal) => {
  const actual = await importOriginal<typeof import("random-words")>()
  return { ...actual, generate: vi.fn(actual.generate) }
})

import {
  claimRandomTag,
  generateRandomTag,
  resolveAvailableTag,
  toOnboardingTagResult,
} from "../../src/onboarding/claimRandomTag"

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

  it("stops on the optimistic success terminal without burning another tag", async () => {
    const register = vi.fn(async (tag: string) => ({ status: "submitted" as const, tag }))
    const generateTag = vi.fn(() => "never-used")
    const result = await claimRandomTag({ preferredTag: "honk-goose", register, generateTag })
    expect(result).toEqual({ status: "submitted", tag: "honk-goose" })
    expect(generateTag).not.toHaveBeenCalled()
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

describe("toOnboardingTagResult", () => {
  it("keeps the sync confirmed outcome as registered", () => {
    expect(toOnboardingTagResult({ status: "registered" }, "alice")).toEqual({
      status: "registered",
      tag: "alice",
    })
  })

  it.each(["submitted", "pending_ambiguous", "needs_credentials"])(
    "treats the resumable session outcome %s as a claimed tag",
    (status) => {
      expect(toOnboardingTagResult({ status }, "alice")).toEqual({
        status: "submitted",
        tag: "alice",
      })
    },
  )

  it("reports a lost name as taken, so the loop retries with a fresh tag", () => {
    expect(toOnboardingTagResult({ status: "taken" }, "alice")).toEqual({ status: "taken" })
  })

  it("keeps already_registered distinct — no other tag can change an account-bound outcome", () => {
    expect(toOnboardingTagResult({ status: "already_registered" }, "alice")).toEqual({
      status: "already_registered",
    })
  })
})

describe("claimRandomTag — already_registered", () => {
  it("stops immediately instead of burning attempts on tags that cannot help", async () => {
    const register = vi.fn(async () => ({ status: "already_registered" } as const))
    const result = await claimRandomTag({
      preferredTag: "alice",
      register,
      generateTag: () => "other",
    })
    expect(result).toEqual({ status: "already_registered" })
    expect(register).toHaveBeenCalledTimes(1)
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

describe("generateRandomTag", () => {
  it("joins the mocked words with a hyphen", () => {
    vi.mocked(generate).mockReturnValueOnce(["honk", "goose"])
    expect(generateRandomTag()).toBe("honk-goose")
    expect(generate).toHaveBeenLastCalledWith({ exactly: 2, minLength: 3, maxLength: 6 })
  })

  it("emits an already-canonical bare tag — raw form, not merely post-normalization", () => {
    for (let i = 0; i < 20; i++) {
      const tag = generateRandomTag()
      // isValidTag alone is too weak: it normalizes before testing, so an uppercase
      // generator would still pass it.
      expect(tag).toBe(normalizeTag(tag))
      expect(/^[a-z]+-[a-z]+$/.test(tag)).toBe(true)
      expect(tag.length).toBeLessThanOrEqual(32)
    }
  })

  it("honours the legacy-reset override shape", () => {
    vi.mocked(generate).mockReturnValueOnce(["quiet", "harbor"])
    expect(generateRandomTag({ minLength: 4, maxLength: undefined })).toBe("quiet-harbor")
    expect(generate).toHaveBeenLastCalledWith({ exactly: 2, minLength: 4, maxLength: undefined })
  })
})
