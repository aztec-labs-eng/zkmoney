import { describe, expect, it } from "vitest"

import { coarseFailureReason } from "../../../src/core/services/metrics/coarseFailureReason"

describe("coarseFailureReason", () => {
  it("maps local error messages to coarse allowlisted buckets", () => {
    expect(coarseFailureReason("User cancelled the request")).toBe("user_cancelled")
    expect(coarseFailureReason("Request timed out after 30s")).toBe("timeout")
    expect(coarseFailureReason("Network request failed")).toBe("network")
    expect(coarseFailureReason("fetch failed: socket hang up")).toBe("network")
    expect(coarseFailureReason("proving failed at kernel circuit")).toBe("proving")
    expect(coarseFailureReason("Insufficient balance for send")).toBe("insufficient_funds")
    expect(coarseFailureReason("Transaction rejected by node")).toBe("rejected")
  })

  it("never passes the message through — unknown inputs collapse to 'unknown'", () => {
    expect(coarseFailureReason("0xdeadbeef secret address leak")).toBe("unknown")
    expect(coarseFailureReason("")).toBe("unknown")
    expect(coarseFailureReason(undefined)).toBe("unknown")
    expect(coarseFailureReason(null)).toBe("unknown")
  })
})
