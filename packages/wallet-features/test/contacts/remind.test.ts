// @vitest-environment node
/** Dropping a request id from a remind state set keeps the set when the id is absent. */
import { describe, expect, it } from "vitest"
import { remindState, without } from "../../src/contacts/remind"

describe("without", () => {
  it("returns the same set when the id is not in it", () => {
    const set = new Set(["a"])
    expect(without(set, "b")).toBe(set)
  })

  it("returns a new set without the id and leaves the old one as it was", () => {
    const set = new Set(["a", "b"])
    const next = without(set, "a")
    expect([...next]).toEqual(["b"])
    expect([...set]).toEqual(["a", "b"])
  })
})

describe("remindState", () => {
  const none = new Set<string>()

  it("reads sending while a send is in flight, even within the hold", () => {
    expect(remindState("a", { sending: new Set(["a"]), failed: new Set(["a"]) }, true)).toBe(
      "sending",
    )
  })

  it("reads sent within the hold, over an earlier failure", () => {
    expect(remindState("a", { sending: none, failed: new Set(["a"]) }, true)).toBe("sent")
  })

  it("reads failed after a failed send, and idle otherwise", () => {
    expect(remindState("a", { sending: none, failed: new Set(["a"]) }, false)).toBe("failed")
    expect(remindState("b", { sending: none, failed: new Set(["a"]) }, false)).toBe("idle")
  })
})
