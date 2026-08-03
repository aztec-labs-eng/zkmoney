import { describe, expect, it } from "vitest"
import { scrub, groupTimer, fireEvent } from "../src/lib/analytics"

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

describe("groupTimer", () => {
  it("keys durations by stage with _ms suffix and closes the last stage on finish", () => {
    const t = groupTimer()
    t.enter("claim")
    t.enter("sponsor")
    const durations = t.finish()
    expect(Object.keys(durations).sort()).toEqual(["claim_ms", "sponsor_ms"])
    for (const v of Object.values(durations)) expect(v).toBeGreaterThanOrEqual(0)
  })

  it("enter returns ms since the previous transition", () => {
    const t = groupTimer()
    expect(t.enter("first")).toBeGreaterThanOrEqual(0)
  })
})
