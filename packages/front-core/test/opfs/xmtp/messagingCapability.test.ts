import { describe, expect, it } from "vitest"
import { messagingCapability } from "../../../src/opfs/xmtp/messagingCapability"

describe("messagingCapability", () => {
  it("fails closed in a runtime without Worker or OPFS (jsdom)", () => {
    expect(messagingCapability()).toBe("unsupported")
  })
})
