import { describe, expect, it } from "vitest"

import {
  DEFAULT_DUPLICATE_NULLIFIER_MATCHER,
  SANDBOX_DUPLICATE_NULLIFIER_MATCHER,
  TESTNET_DUPLICATE_NULLIFIER_MATCHER,
} from "../../src/core/services/transactions/error-shapes"

/**
 * Pins the wire shapes captured during U18 testnet runs (2026-05-01) and
 * the sandbox/legacy phrasings the matcher must keep accepting. If a
 * future Aztec rewording lands, add a row here BEFORE updating the regex.
 */
describe("DEFAULT_DUPLICATE_NULLIFIER_MATCHER", () => {
  // [scenario, message, expected]
  const cases: Array<[string, string, boolean]> = [
    [
      "post-mine replay (testnet, captured 2026-05-01 block 62994)",
      "Invalid tx: Existing nullifier",
      true,
    ],
    [
      "mempool replace-by-fee (testnet, cancel-bias 2026-05-01)",
      "Nullifier conflict with existing tx 0x1897e51fa54ac13f293883e866b793e7e96aaccd508fb59951e7aeeccb5b56ab. Minimum required fee: 1, got: 0",
      true,
    ],
    [
      "speedup mempool eviction (testnet, speedup-race 2026-05-01)",
      "Invalid tx: Existing nullifier",
      true,
    ],
    [
      "legacy 'duplicate nullifier' phrasing",
      "Tx rejected: duplicate nullifier in pool",
      true,
    ],
    [
      "legacy 'nullifier ... duplicates' phrasing",
      "Existing nullifier 0xabc duplicates 0xdef",
      true,
    ],
    ["unrelated tx-validator failure", "Insufficient fee payer balance", false],
    ["unrelated proof failure", "Invalid proof", false],
    ["unrelated network error", "fetch failed: ECONNREFUSED", false],
    ["empty message", "", false],
    [
      "false-positive guard: substring 'null' alone must not match",
      "Got null reference in payload",
      false,
    ],
  ]

  for (const [scenario, message, expected] of cases) {
    it(`${expected ? "matches" : "ignores"}: ${scenario}`, () => {
      expect(DEFAULT_DUPLICATE_NULLIFIER_MATCHER(new Error(message))).toBe(
        expected,
      )
    })
  }

  it("accepts a string argument (matcher boundary tolerates non-Error)", () => {
    expect(
      DEFAULT_DUPLICATE_NULLIFIER_MATCHER("Invalid tx: Existing nullifier"),
    ).toBe(true)
  })

  it("returns false for null / undefined / non-string non-Error inputs", () => {
    expect(DEFAULT_DUPLICATE_NULLIFIER_MATCHER(null)).toBe(false)
    expect(DEFAULT_DUPLICATE_NULLIFIER_MATCHER(undefined)).toBe(false)
    expect(DEFAULT_DUPLICATE_NULLIFIER_MATCHER(42)).toBe(false)
    expect(DEFAULT_DUPLICATE_NULLIFIER_MATCHER({ message: "x" })).toBe(false)
  })

  it("SANDBOX matcher delegates to DEFAULT (not yet pinned)", () => {
    expect(SANDBOX_DUPLICATE_NULLIFIER_MATCHER).toBe(
      DEFAULT_DUPLICATE_NULLIFIER_MATCHER,
    )
  })

  it("TESTNET matcher delegates to DEFAULT (not yet pinned)", () => {
    expect(TESTNET_DUPLICATE_NULLIFIER_MATCHER).toBe(
      DEFAULT_DUPLICATE_NULLIFIER_MATCHER,
    )
  })
})
