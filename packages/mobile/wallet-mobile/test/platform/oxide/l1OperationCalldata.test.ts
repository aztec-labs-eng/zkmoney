import { describe, expect, it } from "vitest"

import {
  encodeL1OperationCalldata,
  decodeL1OperationCalldata,
  L1_OPERATION_BROADCAST_TIERS,
  MAX_L1_OPERATION_CALLDATA_BYTES,
} from "@oxide/oxide-lib/l1_operation_calldata.js"
import { BYTES_PER_FIELD } from "@oxide/oxide-lib/field_bytes.js"

// Capacity is fields * 31 — 31 bytes per field keeps every chunk below the BN254 modulus.
const capacity = (method: string): number =>
  L1_OPERATION_BROADCAST_TIERS.find((t) => t.method === method)!.fields * BYTES_PER_FIELD
const TIER_16K = "broadcast_l1_operation_16k"

// A migration exit carries one Pool.processWithdrawals request: a fixed-size Honk proof plus at
// most MAX_FROZEN_NOTES_PER_REFUND nullifiers. Measured at ~9,572 B, so it must never leave 16k —
// a larger tier means more field arguments on a private L2 call, i.e. a bigger circuit to prove
// on device. U5 asserts the tier at broadcast time; this pins the arithmetic behind that assert.
const WORST_CASE_EXIT_PAYLOAD_BYTES = 9_572

const filled = (n: number): Buffer =>
  Buffer.from(Array.from({ length: n }, (_, i) => (i * 7 + 11) % 256))

describe("L1 operation calldata encoding", () => {
  it("packs a worst-case exit payload into the 16k tier and round-trips it", () => {
    const calldata = filled(WORST_CASE_EXIT_PAYLOAD_BYTES)
    const { tier, bytesLen, fields } = encodeL1OperationCalldata(calldata)

    expect(tier.method).toBe("broadcast_l1_operation_16k")
    expect(bytesLen).toBe(WORST_CASE_EXIT_PAYLOAD_BYTES)
    expect(fields).toHaveLength(tier.fields)
    expect(decodeL1OperationCalldata(bytesLen, fields)).toEqual(calldata)
  })

  it("leaves the exit payload well inside the 16k tier", () => {
    expect(WORST_CASE_EXIT_PAYLOAD_BYTES).toBeLessThan(capacity(TIER_16K))
  })

  it("selects the smallest tier that fits, and steps up one byte past it", () => {
    expect(encodeL1OperationCalldata(filled(capacity(TIER_16K))).tier.method).toBe(
      "broadcast_l1_operation_16k",
    )
    expect(encodeL1OperationCalldata(filled(capacity(TIER_16K) + 1)).tier.method).toBe(
      "broadcast_l1_operation_32k",
    )
  })

  it("pads to the tier width without disturbing the decoded bytes", () => {
    const calldata = filled(100)
    const { bytesLen, fields } = encodeL1OperationCalldata(calldata)
    // Padding fields are zero; the exact length travels separately, so decode ignores them.
    expect(fields.length).toBeGreaterThan(Math.ceil(100 / BYTES_PER_FIELD))
    expect(decodeL1OperationCalldata(bytesLen, fields)).toEqual(calldata)
  })

  it("throws above the maximum rather than truncating", () => {
    expect(() => encodeL1OperationCalldata(filled(MAX_L1_OPERATION_CALLDATA_BYTES + 1))).toThrow(
      /max/,
    )
  })
})
