import { describe, expect, it } from "vitest"
import {
  campaignRumHttpAllowlist,
  campaignRumPage,
  safeCampaignRumError,
  shouldIgnoreCampaignRumError,
} from "../src/lib/rumPolicy"

describe("campaign RUM privacy policy", () => {
  it("rejects automatic errors containing identifiers or credentials", () => {
    const event = (message: string) => ({ message, filename: "" }) as ErrorEvent
    expect(shouldIgnoreCampaignRumError(event("failed for person@example.com"))).toBe(true)
    expect(shouldIgnoreCampaignRumError(event("request /invite/bcdfghj failed"))).toBe(true)
    expect(shouldIgnoreCampaignRumError(event("campaign initialization failed"))).toBe(false)
    expect(safeCampaignRumError(new Error("api_key=secret"))).toBe(false)
  })

  it("accepts stack locations only from immutable same-origin JavaScript assets", () => {
    const event = (filename: string) => ({ message: "failed", filename }) as ErrorEvent
    expect(
      shouldIgnoreCampaignRumError(
        event("https://launch.zk.money/assets/index-abc123.js"),
        "https://launch.zk.money",
      ),
    ).toBe(false)
    expect(
      shouldIgnoreCampaignRumError(
        event("https://launch.zk.money/assets/index-abc123.js?invite=private"),
        "https://launch.zk.money",
      ),
    ).toBe(true)
    expect(
      shouldIgnoreCampaignRumError(
        event("https://third-party.example/widget.js"),
        "https://launch.zk.money",
      ),
    ).toBe(true)
  })

  it("accepts only reviewed public same-origin endpoints", () => {
    const allowlist = campaignRumHttpAllowlist("https://launch.zk.money")
    expect(
      allowlist.some((pattern) => pattern.test("https://launch.zk.money/api/eligibility/root")),
    ).toBe(true)
    expect(
      allowlist.some((pattern) =>
        pattern.test("https://launch.zk.money/api/eligibility/tree?root=private"),
      ),
    ).toBe(false)
    expect(
      allowlist.some((pattern) => pattern.test("https://launch.zk.money/api/invites/mine")),
    ).toBe(false)
  })

  it("maps application state onto closed page names", () => {
    expect(campaignRumPage("landing", null)).toBe("campaign.landing")
    expect(campaignRumPage("queue", "share-tag")).toBe("campaign.share_tag")
  })
})
