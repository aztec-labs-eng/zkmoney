import { describe, expect, it, vi } from "vitest"
import { fireEvent, lapTimer, scrub } from "../src/lib/analytics"

describe("fireEvent", () => {
  it("is a no-op without VITE_ZKMONEY_API_URL", () => {
    expect(() => fireEvent("onboarding_started", { has_claim_link: true })).not.toThrow()
  })
})

describe("scrub", () => {
  it("strips @tags", () => {
    expect(scrub("@honktheg00se is already taken")).toBe("@<tag> is already taken")
  })

  it("strips emails before the @tag pass mangles them", () => {
    expect(scrub("failed for foo@bar.com sadly")).toBe("failed for <email> sadly")
  })

  it("caps length at 200", () => {
    expect(scrub("x".repeat(500))).toHaveLength(200)
  })
})

describe("lapTimer", () => {
  it("measures from creation to the first call, then between calls", () => {
    const now = vi.spyOn(performance, "now")
    now.mockReturnValueOnce(1000) // created
    const lap = lapTimer()
    now.mockReturnValueOnce(1250)
    expect(lap()).toBe(250)
    now.mockReturnValueOnce(1400)
    expect(lap()).toBe(150)
    now.mockRestore()
  })
})
