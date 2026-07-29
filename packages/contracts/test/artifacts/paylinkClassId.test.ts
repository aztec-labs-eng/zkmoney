/**
 * Paylink class-id drift sentinel (ULT-197).
 *
 * A paylink escrow's on-chain address is derived from the paylink contract's
 * class id at deploy time. If a release changes paylink bytecode, the class id
 * moves, the receiver/refunder recomputes a different address from the current
 * bundle, and in-flight paylinks become both unclaimable and unrefundable
 * (funds stranded at the original escrow). `EXPECTED_PAYLINK_CLASS_IDS` already
 * pins the values; this test fails CI on any drift so a paylink recompile can't
 * ship without the deliberate re-pin (+ the URL-side originalClassId migration).
 *
 * Re-pin ONLY on a deliberate paylink-contract change: recompile, refresh the
 * snapshot (`… deploy.ts … --recompilePaylinks`, which rewrites
 * EXPECTED_PAYLINK_CLASS_IDS), then this test tracks the new values.
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

import type { ContractName } from "@obsidion/core"
import { DEFAULT_CONTRACTS, EXPECTED_PAYLINK_CLASS_IDS } from "@obsidion/core/constants"
import { getHardcodedArtifact } from "../../src/services/utils.js"

describe("Paylink class ids", () => {
  const pinned = Object.entries(EXPECTED_PAYLINK_CLASS_IDS) as Array<[ContractName, string]>

  it("pins at least the shipped paylink contracts", () => {
    // Guard against the pin table silently emptying (which would make every
    // per-contract assertion vacuously pass).
    expect(pinned.length).toBeGreaterThan(0)
  })

  for (const [name, expected] of pinned) {
    it(`${name} matches its pinned class id (drift sentinel)`, async () => {
      const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS[name])
      const cls = await getContractClassFromArtifact(artifact)
      expect(cls.id.toString()).toBe(expected)
    })
  }
})
