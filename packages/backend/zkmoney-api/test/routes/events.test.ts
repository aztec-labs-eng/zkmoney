import { describe, expect, it } from "vitest"
import { EventSchema } from "../../src/routes/events.js"

describe("EventSchema", () => {
  it("rejects invalid bodies", () => {
    expect(EventSchema.safeParse({}).success).toBe(false)
    expect(EventSchema.safeParse({ event: "" }).success).toBe(false)
    expect(EventSchema.safeParse({ event: "x".repeat(65) }).success).toBe(false)
    expect(EventSchema.safeParse({ event: "e", props: "nope" }).success).toBe(false)
  })
})
