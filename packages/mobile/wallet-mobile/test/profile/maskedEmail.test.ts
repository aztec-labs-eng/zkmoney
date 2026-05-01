import { describe, expect, it } from "vitest"
import { maskedEmail } from "../../src/profile/maskedEmail"

describe("maskedEmail", () => {
  it("masks a normal email to first_char + *** + domain", () => {
    expect(maskedEmail("private@zkmoney.com")).toBe("p***@zkmoney.com")
  })

  it("returns undefined for undefined input", () => {
    expect(maskedEmail(undefined)).toBeUndefined()
  })

  it("returns undefined for empty string", () => {
    expect(maskedEmail("")).toBeUndefined()
  })

  it("returns the input unchanged when no @ is present", () => {
    expect(maskedEmail("notanemail")).toBe("notanemail")
  })

  it("returns the input unchanged when @ is the first character", () => {
    expect(maskedEmail("@domain.com")).toBe("@domain.com")
  })

  it("masks single-character local parts", () => {
    expect(maskedEmail("a@b.co")).toBe("a***@b.co")
  })
})
