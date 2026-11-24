import { describe, expect, it } from "vitest"
import { PaylinkWindowClosedError } from "../../../src/core/services/paylink/refundRevert"
import { paylinkWindowRevert } from "../../../src/engine/paylinks/claims"

describe("paylinkWindowRevert", () => {
  it("names a claim the escrow refused before its window opened", () => {
    expect(paylinkWindowRevert(new Error("Assertion failed: window not open"))).toBe("notOpen")
  })

  it("names a claim refused once its window closed, from the escrow or the wallet's pre-flight", () => {
    expect(paylinkWindowRevert(new Error("Invalid expiration timestamp"))).toBe("closed")
    expect(paylinkWindowRevert(new PaylinkWindowClosedError())).toBe("closed")
  })

  it("names no gate for any other failure", () => {
    expect(paylinkWindowRevert(new Error("existing nullifier"))).toBeUndefined()
    expect(paylinkWindowRevert(undefined)).toBeUndefined()
  })
})
