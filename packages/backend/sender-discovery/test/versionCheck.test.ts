/**
 * Unit tests for the canonical app-version grammar and comparison helpers.
 *
 * The grammar is load-bearing: it's the regex used at the Zod-validation
 * layer, the parsing layer, and (implicitly) the iOS client's sender side
 * when it builds `clientDataHash`. All three must agree on what counts as
 * canonical.
 */

import { describe, it, expect } from "vitest"
import {
  parseVersion,
  compareVersions,
  isBelowFloor,
} from "../src/appAttest/versionCheck.js"

describe("parseVersion", () => {
  it.each([
    "0.0.0",
    "1.0.0",
    "2.14.3",
    "10.20.30",
    "9999.9999.9999",
    "0.1.0",
  ])("accepts canonical '%s'", (raw) => {
    const v = parseVersion(raw)
    expect(v).not.toBeNull()
    expect(v!.raw).toBe(raw)
  })

  it("parses major/minor/patch correctly", () => {
    expect(parseVersion("2.14.3")).toEqual({
      raw: "2.14.3",
      major: 2,
      minor: 14,
      patch: 3,
    })
  })

  it.each([
    "01.0.0",       // leading zero on major
    "1.01.0",       // leading zero on minor
    "1.0.01",       // leading zero on patch
    "1.2",          // two components only
    "1.2.3.4",      // four components
    "1.2.3-beta",   // prerelease suffix
    "1.2.3+build",  // build metadata
    "v1.2.3",       // v-prefix
    "1.2.3 ",       // trailing whitespace
    " 1.2.3",       // leading whitespace
    "",             // empty
    "1.2.a",        // non-digit
    "100000.0.0",   // exceeds 4-digit cap
  ])("rejects non-canonical '%s'", (raw) => {
    expect(parseVersion(raw)).toBeNull()
  })
})

describe("compareVersions", () => {
  const cases: Array<[string, string, number]> = [
    ["0.0.0", "0.0.0", 0],
    ["1.0.0", "1.0.0", 0],
    ["2.14.3", "2.14.3", 0],

    ["1.0.0", "2.0.0", -1],
    ["2.0.0", "1.0.0", 1],

    ["1.2.3", "1.3.0", -1],
    ["1.3.0", "1.2.3", 1],

    ["1.2.3", "1.2.4", -1],
    ["1.2.4", "1.2.3", 1],

    // Major dominates minor + patch.
    ["1.99.99", "2.0.0", -1],
    ["2.0.0", "1.99.99", 1],

    // Minor dominates patch.
    ["1.2.99", "1.3.0", -1],
    ["1.3.0", "1.2.99", 1],
  ]
  it.each(cases)("compareVersions(%s, %s) === %s", (a, b, expected) => {
    const va = parseVersion(a)!
    const vb = parseVersion(b)!
    expect(compareVersions(va, vb)).toBe(expected)
  })
})

describe("isBelowFloor", () => {
  const floor = parseVersion("2.15.0")!

  it.each(["0.0.0", "1.99.99", "2.14.99", "2.14.3"])(
    "%s is below floor 2.15.0",
    (below) => {
      expect(isBelowFloor(parseVersion(below)!, floor)).toBe(true)
    },
  )

  it.each(["2.15.0", "2.15.1", "2.16.0", "3.0.0", "10.0.0"])(
    "%s is at or above floor 2.15.0",
    (atOrAbove) => {
      expect(isBelowFloor(parseVersion(atOrAbove)!, floor)).toBe(false)
    },
  )
})
