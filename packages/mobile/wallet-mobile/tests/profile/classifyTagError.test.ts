import { describe, expect, it } from "vitest"
import { classifyTagError } from "../../src/profile/classifyTagError"

describe("classifyTagError", () => {
  it("maps 'tag already taken' to taken copy", () => {
    expect(classifyTagError(new Error("Tag already taken"))).toBe("That tag is taken")
  })

  it("maps 'edit limit reached' (HTTP 403) to editCount copy", () => {
    expect(classifyTagError(new Error("edit limit reached"))).toBe(
      "Tag can only be changed once",
    )
  })

  it("maps 'tag does not belong to this account' to restart copy", () => {
    expect(
      classifyTagError(new Error("tag does not belong to this account")),
    ).toMatch(/restart the app/i)
  })

  it("maps 'App Attest assertion required' (HTTP 400) to attestation copy with simulator hint", () => {
    expect(
      classifyTagError(new Error("App Attest assertion required for attested accounts")),
    ).toMatch(/simulator/i)
  })

  it("maps network errors to connection copy", () => {
    expect(classifyTagError(new Error("network request failed"))).toMatch(/connection/i)
    expect(classifyTagError(new Error("fetch timeout"))).toMatch(/connection/i)
  })

  it("falls back to generic copy for unknown errors", () => {
    expect(classifyTagError(new Error("Update failed: 500"))).toBe("Couldn't update tag — try again")
  })

  it("handles non-Error thrown values", () => {
    expect(classifyTagError("plain string reject")).toBe("Couldn't update tag — try again")
    expect(classifyTagError(undefined)).toBe("Couldn't update tag — try again")
  })
})
