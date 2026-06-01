/**
 * IS_TEST_MODE startup guard (R-SEC5).
 */

import { describe, it, expect } from "vitest"
import { Network } from "@obsidion/core/constants"

import { assertTestModeAllowed } from "../../src/utils/testModeGuard.js"

describe("assertTestModeAllowed", () => {
  it("allows test mode on the sandbox network", () => {
    expect(() => assertTestModeAllowed(true, Network.SANDBOX)).not.toThrow()
  })

  it("throws when test mode is set on testnet", () => {
    expect(() => assertTestModeAllowed(true, Network.TESTNET)).toThrow(/IS_TEST_MODE/)
  })

  it("throws when test mode is set on mainnet", () => {
    expect(() => assertTestModeAllowed(true, Network.MAINNET)).toThrow(/IS_TEST_MODE/)
  })

  it("is a no-op when test mode is off, on any network", () => {
    expect(() => assertTestModeAllowed(false, Network.MAINNET)).not.toThrow()
    expect(() => assertTestModeAllowed(false, Network.TESTNET)).not.toThrow()
    expect(() => assertTestModeAllowed(false, Network.SANDBOX)).not.toThrow()
  })
})
