import { describe, expect, it } from "vitest"
import { EventSchema } from "../../src/routes/events.js"

describe("EventSchema", () => {
  it("accepts a full event body", () => {
    const result = EventSchema.safeParse({
      event: "onboarding_started",
      session_id: "s1",
      platform: "web",
      app_version: "1.0.0",
      props: { has_claim_link: false, duration_ms: 12 },
    })
    expect(result.success).toBe(true)
  })

  it("accepts a minimal body", () => {
    expect(EventSchema.safeParse({ event: "e" }).success).toBe(true)
  })

  it("rejects invalid bodies", () => {
    expect(EventSchema.safeParse({}).success).toBe(false)
    expect(EventSchema.safeParse({ event: "" }).success).toBe(false)
    expect(EventSchema.safeParse({ event: "x".repeat(65) }).success).toBe(false)
    expect(EventSchema.safeParse({ event: "e", props: "nope" }).success).toBe(false)
  })
})
